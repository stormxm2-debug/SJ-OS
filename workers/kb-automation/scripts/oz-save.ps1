# SJ-OS KB worker - saves the consent form shown by the "OZ report viewer" window as a PDF.
# Started by src/ozAutoSave.ts just before [print] is clicked. ASCII only on purpose: Windows
# PowerShell 5.1 reads files without BOM as ANSI, so Korean window titles arrive through SJ_OZ_* variables.
# Output (one ASCII line each): READY <old windows> | SAVED closed | SAVED open | FAIL <reason>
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
    [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    const uint WM_NULL = 0, WM_SETTEXT = 0x0C, WM_GETTEXT = 0x0D, WM_CLOSE = 0x10, BM_CLICK = 0xF5, ABORT_IF_HUNG = 2;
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

        List<IntPtr> combos = Children(dialog, "ComboBox");
        bool pdf = combos.Count == 0;
        foreach (IntPtr h in combos) if (Text(h).IndexOf("pdf", StringComparison.OrdinalIgnoreCase) >= 0) pdf = true;
        if (!pdf) return "FAIL not-pdf";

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
                if (Written(path)) return Close(viewer, pid);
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
            Say("READY " + before.Count);
            Say(Save(before, viewerTitle, Env("SJ_OZ_DIALOG"), Env("SJ_OZ_BROWSE"), Env("SJ_OZ_OK"), path, waitMs));
        }
        catch (Exception e) { Say("FAIL " + e.GetType().Name); }
    }
}
'@
try { Add-Type -TypeDefinition $source } catch { [Console]::Out.WriteLine('FAIL compile'); exit 1 }
[SjOzSaver]::Run()
