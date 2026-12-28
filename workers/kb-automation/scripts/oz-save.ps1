# SJ-OS KB worker - saves the consent form shown by the "OZ report viewer" window as a PDF.
# Started by src/ozAutoSave.ts just before [print] is clicked. ASCII only on purpose: Windows
# PowerShell 5.1 reads files without BOM as ANSI, so Korean window titles arrive through SJ_OZ_* variables.
# Output (one ASCII line each): READY <old windows> | SAVED closed | SAVED open | FAIL <reason> [lists]
# [lists] = what the save dialog offers as file formats, non-ASCII written as \uXXXX. Never the path or the form.
# SJ_OZ_DIRECT=1: the save dialog opens by itself without a viewer window. Only a dialog opened after READY is used.
# Rules: only a viewer window opened after READY is used, keys are sent only while that window is
# in front, and on any failure everything is left open so that a person can finish the save.
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class SjOzSaver
{
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetClassNameW")] static extern int GetClassName(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendGet(IntPtr h, uint msg, IntPtr w, StringBuilder l, uint flags, uint ms, out IntPtr res);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendSet(IntPtr h, uint msg, IntPtr w, string l, uint flags, uint ms, out IntPtr res);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendNum(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr res);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
    [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    const uint WM_NULL = 0, WM_SETTEXT = 0x0C, WM_GETTEXT = 0x0D, WM_CLOSE = 0x10, BM_CLICK = 0xF5, ABORT_IF_HUNG = 2;
    const uint WM_COMMAND = 0x111, CB_GETCOUNT = 0x146, CB_GETLBTEXT = 0x148, CB_SETCURSEL = 0x14E;
    static int parentPid;

    static void Say(string line) { Console.Out.WriteLine(line); Console.Out.Flush(); }

    // The worker was closed: never touch any window after that.
    static void Rest(int ms)
    {
        Thread.Sleep(ms);
        if (parentPid <= 0) return;
        bool gone = false;
        try { using (Process p = Process.GetProcessById(parentPid)) { gone = p.HasExited; } } catch (ArgumentException) { gone = true; } catch (Exception) { }
        if (gone) Environment.Exit(3);
    }

    static string Title(IntPtr h) { StringBuilder s = new StringBuilder(512); GetWindowText(h, s, s.Capacity); return s.ToString().Trim(); }
    static string Class(IntPtr h) { StringBuilder s = new StringBuilder(256); GetClassName(h, s, s.Capacity); return s.ToString(); }
    static string Text(IntPtr h)
    {
        StringBuilder s = new StringBuilder(2048); IntPtr r;
        if (SendGet(h, WM_GETTEXT, new IntPtr(s.Capacity), s, ABORT_IF_HUNG, 2000, out r) == IntPtr.Zero) return "";
        return s.ToString().Trim();
    }
    static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
    static bool Alive(IntPtr h) { IntPtr r; return SendGet(h, WM_NULL, IntPtr.Zero, null, ABORT_IF_HUNG, 1000, out r) != IntPtr.Zero; }

    static List<IntPtr> TopWindows()
    {
        List<IntPtr> all = new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr l) { if (IsWindowVisible(h)) all.Add(h); return true; }, IntPtr.Zero);
        return all;
    }
    static List<IntPtr> Children(IntPtr parent, string cls)
    {
        List<IntPtr> all = new List<IntPtr>();
        EnumChildWindows(parent, delegate(IntPtr h, IntPtr l) { if (IsWindowVisible(h) && Class(h).IndexOf(cls, StringComparison.OrdinalIgnoreCase) >= 0) all.Add(h); return true; }, IntPtr.Zero);
        return all;
    }
    static List<IntPtr> Viewers(string title)
    {
        List<IntPtr> found = new List<IntPtr>();
        foreach (IntPtr h in TopWindows()) if (Title(h).StartsWith(title, StringComparison.Ordinal)) found.Add(h);
        return found;
    }
    static IntPtr Dialog(IntPtr viewer, uint pid, string title)
    {
        foreach (IntPtr h in TopWindows()) if (h != viewer && Pid(h) == pid && Title(h) == title && Children(h, "Edit").Count > 0) return h;
        return IntPtr.Zero;
    }
    static IntPtr Button(IntPtr dialog, string text)
    {
        foreach (IntPtr h in Children(dialog, "Button")) if (Text(h).Replace("&", "").StartsWith(text, StringComparison.Ordinal)) return h;
        return IntPtr.Zero;
    }

    static INPUT Key(ushort vk, bool up)
    {
        INPUT i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.flags = up ? 2u : 0u; return i;
    }
    static bool Focus(IntPtr h)
    {
        for (int i = 0; i < 6; i++)
        {
            if (GetForegroundWindow() == h) return true;
            if (IsIconic(h)) ShowWindow(h, 9);
            // An empty mouse event lets this process bring a window to the front (no movement, no click).
            INPUT[] nudge = new INPUT[1];
            SendInput(1, nudge, Marshal.SizeOf(typeof(INPUT)));
            SetForegroundWindow(h);
            Rest(150);
        }
        return GetForegroundWindow() == h;
    }
    static bool ModifierDown()
    {
        foreach (int vk in new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }) if (GetAsyncKeyState(vk) < 0) return true;
        return false;
    }
    static bool PressCtrlS(IntPtr viewer)
    {
        for (int i = 0; i < 20 && ModifierDown(); i++) Rest(100);
        if (ModifierDown() || GetForegroundWindow() != viewer) return false;
        INPUT[] keys = new INPUT[] { Key(0x11, false), Key(0x53, false), Key(0x53, true), Key(0x11, true) };
        return SendInput(4, keys, Marshal.SizeOf(typeof(INPUT))) == 4;
    }

    static bool Written(string path)
    {
        try
        {
            FileInfo f = new FileInfo(path);
            if (!f.Exists || f.Length == 0) return false;
            using (FileStream s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None)) { return s.Length > 0; }
        }
        catch (Exception) { return false; }
    }

    static IntPtr PathBox(IntPtr dialog, string browse)
    {
        List<IntPtr> edits = new List<IntPtr>();
        foreach (IntPtr h in Children(dialog, "Edit")) if (Class(GetParent(h)).IndexOf("Combo", StringComparison.OrdinalIgnoreCase) < 0) edits.Add(h);
        if (edits.Count == 1) return edits[0];
        IntPtr button = Button(dialog, browse);
        if (button == IntPtr.Zero) return IntPtr.Zero;
        RECT b; GetWindowRect(button, out b);
        foreach (IntPtr h in edits) { RECT e; GetWindowRect(h, out e); if (e.T < b.B && e.B > b.T && e.L < b.L) return h; }
        return IntPtr.Zero;
    }

    static int Count(IntPtr combo)
    {
        IntPtr r;
        if (SendNum(combo, CB_GETCOUNT, IntPtr.Zero, IntPtr.Zero, ABORT_IF_HUNG, 2000, out r) == IntPtr.Zero) return 0;
        return (int)Math.Max(0, Math.Min(50, r.ToInt64()));
    }
    static string Item(IntPtr combo, int index)
    {
        StringBuilder s = new StringBuilder(2048); IntPtr r;
        if (SendGet(combo, CB_GETLBTEXT, new IntPtr(index), s, ABORT_IF_HUNG, 2000, out r) == IntPtr.Zero) return "";
        return s.ToString().Trim();
    }
    static bool SaysPdf(string s) { return s.IndexOf("pdf", StringComparison.OrdinalIgnoreCase) >= 0; }

    // Choose an entry the way a click does: the dialog only notices it when it is told (CBN_SELENDOK, CBN_SELCHANGE).
    static void Choose(IntPtr combo, int index)
    {
        IntPtr r, parent = GetParent(combo);
        SendNum(combo, CB_SETCURSEL, new IntPtr(index), IntPtr.Zero, ABORT_IF_HUNG, 2000, out r);
        foreach (int code in new int[] { 9, 1 })
            SendNum(parent, WM_COMMAND, new IntPtr((code << 16) | (GetDlgCtrlID(combo) & 0xFFFF)), combo, ABORT_IF_HUNG, 3000, out r);
    }

    // The format list may still be filling up, or may show another format than PDF.
    // If its text cannot be read at all, go on: the saved file itself is checked before the window is closed.
    static bool PickPdf(IntPtr dialog)
    {
        Stopwatch clock = Stopwatch.StartNew();
        bool readable = false;
        do
        {
            List<IntPtr> combos = Children(dialog, "ComboBox");
            if (combos.Count == 0) return true;
            foreach (IntPtr h in combos) { string s = Text(h); if (SaysPdf(s)) return true; if (s != "") readable = true; }
            foreach (IntPtr h in combos)
                for (int i = 0, n = Count(h); i < n; i++)
                {
                    string s = Item(h, i);
                    if (s != "") readable = true;
                    if (!SaysPdf(s)) continue;
                    Choose(h, i);
                    Rest(400);
                    if (SaysPdf(Text(h))) return true;
                    break;
                }
            Rest(250);
        } while (clock.ElapsedMilliseconds < 4000 && IsWindow(dialog));
        return !readable && IsWindow(dialog);
    }

    // For the worker log when PDF could not be chosen: shown text and entries of each list.
    static string Lists(IntPtr dialog)
    {
        StringBuilder all = new StringBuilder();
        foreach (IntPtr h in Children(dialog, "ComboBox"))
        {
            List<string> items = new List<string>();
            int n = Count(h);
            for (int i = 0; i < n && i < 15; i++) items.Add(Item(h, i));
            all.Append("[" + Text(h) + "] " + n + ": " + string.Join(" / ", items.ToArray()) + "; ");
        }
        StringBuilder ascii = new StringBuilder();
        foreach (char c in all.ToString())
        {
            if (c >= ' ' && c < (char)127 && c != '\\') ascii.Append(c);
            else ascii.Append("\\u" + ((int)c).ToString("x4"));
            if (ascii.Length > 900) break;
        }
        return ascii.ToString();
    }

    static bool IsPdfFile(string path)
    {
        try
        {
            using (FileStream s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                byte[] b = new byte[5];
                return s.Read(b, 0, 5) == 5 && Encoding.ASCII.GetString(b) == "%PDF-";
            }
        }
        catch (Exception) { return false; }
    }

    // A message box with a single button ("saved") only needs to be acknowledged.
    static void Acknowledge(IntPtr viewer, uint pid)
    {
        foreach (IntPtr h in TopWindows())
        {
            if (h == viewer || Pid(h) != pid || Class(h) != "#32770") continue;
            List<IntPtr> buttons = Children(h, "Button");
            if (buttons.Count == 1 && Children(h, "Edit").Count == 0) PostMessage(buttons[0], BM_CLICK, IntPtr.Zero, IntPtr.Zero);
        }
    }

    // Save dialogs of the report program: title, path box, browse and ok buttons must all be there.
    static List<IntPtr> SaveDialogs(string title, string browse, string ok)
    {
        List<IntPtr> found = new List<IntPtr>();
        foreach (IntPtr h in TopWindows())
            if (Title(h) == title && Children(h, "Edit").Count > 0 && Button(h, browse) != IntPtr.Zero && Button(h, ok) != IntPtr.Zero) found.Add(h);
        return found;
    }

    static string SaveDirect(HashSet<IntPtr> before, string viewerTitle, string dialogTitle, string browse, string ok, string path, int waitMs)
    {
        Stopwatch clock = Stopwatch.StartNew();
        IntPtr dialog = IntPtr.Zero;
        while (dialog == IntPtr.Zero)
        {
            if (clock.ElapsedMilliseconds > waitMs) return "FAIL no-window";
            Rest(300);
            List<IntPtr> found = new List<IntPtr>();
            foreach (IntPtr h in SaveDialogs(dialogTitle, browse, ok)) if (!before.Contains(h)) found.Add(h);
            if (found.Count > 1) return "FAIL layout";
            if (found.Count == 1) dialog = found[0];
        }
        uint pid = Pid(dialog);
        Rest(500);
        string result = Fill(dialog, browse, ok, path);
        if (result != "") return result;
        // Acknowledge a "saved" message, then close a report window that belongs to this save.
        for (int i = 0; i < 8; i++) { Acknowledge(dialog, pid); Rest(250); }
        foreach (IntPtr h in Viewers(viewerTitle)) if (!before.Contains(h) && Pid(h) == pid) return Close(h, pid);
        return IsWindow(dialog) && IsWindowVisible(dialog) ? "SAVED open" : "SAVED closed";
    }

    static string Save(HashSet<IntPtr> before, string viewerTitle, string dialogTitle, string browse, string ok, string path, int waitMs)
    {
        Stopwatch clock = Stopwatch.StartNew();
        IntPtr viewer = IntPtr.Zero;
        while (viewer == IntPtr.Zero)
        {
            if (clock.ElapsedMilliseconds > waitMs) return "FAIL no-window";
            Rest(300);
            foreach (IntPtr h in Viewers(viewerTitle)) if (!before.Contains(h)) { viewer = h; break; }
        }
        uint pid = Pid(viewer);

        // Let the report finish loading: the window must stay usable for 2.5 seconds.
        clock = Stopwatch.StartNew();
        Stopwatch calm = Stopwatch.StartNew();
        while (calm.ElapsedMilliseconds < 2500)
        {
            if (!IsWindow(viewer)) return "FAIL closed";
            if (clock.ElapsedMilliseconds > 60000) return "FAIL busy";
            Rest(250);
            if (!IsWindowEnabled(viewer) || !Alive(viewer)) calm = Stopwatch.StartNew();
        }

        IntPtr dialog = IntPtr.Zero;
        bool focused = false;
        for (int attempt = 0; attempt < 5 && dialog == IntPtr.Zero; attempt++)
        {
            if (!IsWindow(viewer)) return "FAIL closed";
            if (IsWindowEnabled(viewer) && Focus(viewer) && PressCtrlS(viewer)) focused = true;
            clock = Stopwatch.StartNew();
            while (dialog == IntPtr.Zero && clock.ElapsedMilliseconds < 5000) { Rest(200); dialog = Dialog(viewer, pid, dialogTitle); }
        }
        if (dialog == IntPtr.Zero) return focused ? "FAIL no-dialog" : "FAIL no-focus";
        Rest(300);
        string result = Fill(dialog, browse, ok, path);
        return result != "" ? result : Close(viewer, pid);
    }

    // Puts the path into the save dialog and presses ok. Empty = a complete PDF was written.
    static string Fill(IntPtr dialog, string browse, string ok, string path)
    {
        Stopwatch clock;
        if (!PickPdf(dialog)) return IsWindow(dialog) ? "FAIL not-pdf " + Lists(dialog) : "FAIL layout";

        IntPtr box = PathBox(dialog, browse), okButton = Button(dialog, ok), res;
        if (box == IntPtr.Zero || okButton == IntPtr.Zero) return "FAIL layout";
        SendSet(box, WM_SETTEXT, IntPtr.Zero, path, ABORT_IF_HUNG, 3000, out res);
        if (Text(box) != path) return "FAIL no-path";

        for (int attempt = 0; attempt < 3; attempt++)
        {
            if (IsWindow(dialog) && IsWindowVisible(dialog) && IsWindowEnabled(dialog) && IsWindowEnabled(okButton))
            {
                Focus(dialog);
                PostMessage(okButton, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
            }
            clock = Stopwatch.StartNew();
            // Once the dialog accepted the path, writing the file may take a while.
            while (clock.ElapsedMilliseconds < (IsWindow(dialog) && IsWindowVisible(dialog) && IsWindowEnabled(dialog) ? 5000 : 30000))
            {
                Rest(250);
                if (Written(path)) return IsPdfFile(path) ? "" : "FAIL not-pdf-file";
            }
        }
        return "FAIL no-file";
    }

    static string Close(IntPtr viewer, uint pid)
    {
        for (int i = 0; i < 24 && IsWindow(viewer); i++)
        {
            if (!IsWindowEnabled(viewer)) Acknowledge(viewer, pid);
            else if (i % 8 == 0) PostMessage(viewer, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            Rest(250);
        }
        return IsWindow(viewer) && IsWindowVisible(viewer) ? "SAVED open" : "SAVED closed";
    }

    static string Env(string name) { return (Environment.GetEnvironmentVariable(name) ?? "").Trim(); }

    public static void Run()
    {
        int waitMs;
        int.TryParse(Env("SJ_OZ_PARENT"), out parentPid);
        if (!int.TryParse(Env("SJ_OZ_WAIT_MS"), out waitMs)) waitMs = 300000;
        string viewerTitle = Env("SJ_OZ_VIEWER"), path = Env("SJ_OZ_PATH");
        if (viewerTitle == "" || path == "") { Say("FAIL settings"); return; }
        try
        {
            HashSet<IntPtr> before = new HashSet<IntPtr>(Viewers(viewerTitle));
            bool direct = Env("SJ_OZ_DIRECT") == "1";
            if (direct) before.UnionWith(SaveDialogs(Env("SJ_OZ_DIALOG"), Env("SJ_OZ_BROWSE"), Env("SJ_OZ_OK")));
            Say("READY " + before.Count);
            if (direct) Say(SaveDirect(before, viewerTitle, Env("SJ_OZ_DIALOG"), Env("SJ_OZ_BROWSE"), Env("SJ_OZ_OK"), path, waitMs));
            else Say(Save(before, viewerTitle, Env("SJ_OZ_DIALOG"), Env("SJ_OZ_BROWSE"), Env("SJ_OZ_OK"), path, waitMs));
        }
        catch (Exception e) { Say("FAIL " + e.GetType().Name); }
    }
}
'@
try { Add-Type -TypeDefinition $source } catch { [Console]::Out.WriteLine('FAIL compile'); exit 1 }
[SjOzSaver]::Run()
