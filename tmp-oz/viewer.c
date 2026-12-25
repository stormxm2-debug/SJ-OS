// 시험용 가짜 "오즈 리포트 뷰어" — 사진에서 본 창 구성(메뉴·Ctrl+S·저장 창)을 흉내 낸다.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <wchar.h>
#include <stdio.h>
static int o_ozd,o_late,o_od,o_odx,ispdf=1; static HWND FM; static int o_noacc,o_popup,o_xls,o_slow,o_confirm,o_loading,o_nofile,o_onepage; static HWND W,E,D; static wchar_t tag[64]=L"new";
static void logf_(const char*m){FILE*f=fopen("viewer.log","a");char t[80];WideCharToMultiByte(CP_UTF8,0,tag,-1,t,80,0,0);fprintf(f,"%s %s\n",t,m);fclose(f);}
static DWORD WINAPI writer(LPVOID p){FILE*f=_wfopen((wchar_t*)p,L"wb");if(!f){logf_("openfail");return 0;}if(!ispdf){fputs("OZD not a pdf\n",f);fclose(f);logf_("written-other");return 0;}fputs("%PDF-1.7\n",f);fflush(f);for(int i=0;i<(o_slow?20:3);i++){for(int k=0;k<2000;k++)fputs("0123456789\n",f);fflush(f);Sleep(150);}fputs("%%EOF\n",f);fclose(f);logf_("written");if(o_popup)MessageBoxW(W,L"저장되었습니다.",L"오즈 리포트 뷰어 알림",MB_OK);return 0;}
static LRESULT CALLBACK DP(HWND h,UINT m,WPARAM w,LPARAM l){
 if(m==WM_COMMAND){int id=LOWORD(w);
  if(id==IDOK&&HIWORD(w)==BN_CLICKED){static wchar_t p[1024];GetWindowTextW(E,p,1024);if(!p[0]){logf_("emptypath");MessageBoxW(h,L"저장 경로를 입력하세요.",L"알림",MB_OK);return 0;}
    EnableWindow(W,1);DestroyWindow(h);D=0;SetActiveWindow(W);if(!o_nofile)CreateThread(0,0,writer,p,0,0);else logf_("nofile");return 0;}
  if(id==11&&HIWORD(w)==CBN_SELCHANGE&&o_ozd){wchar_t s[200]=L"";SendMessageW(FM,CB_GETLBTEXT,SendMessageW(FM,CB_GETCURSEL,0,0),(LPARAM)s);ispdf=wcsstr(s,L"pdf")!=0;logf_(ispdf?"format-pdf":"format-other");SetWindowTextW(E,L"");return 0;}
  if(id==IDCANCEL){EnableWindow(W,1);DestroyWindow(h);D=0;return 0;}}
 if(m==WM_CLOSE){EnableWindow(W,1);DestroyWindow(h);D=0;return 0;}
 if(m==WM_TIMER){KillTimer(h,7);SendMessageW(FM,CB_ADDSTRING,0,(LPARAM)L"Adobe PDF File(*.pdf)");SendMessageW(FM,CB_SETCURSEL,0,0);logf_("list-filled");return 0;}
 return DefWindowProcW(h,m,w,l);}
static HWND mk(const wchar_t*c,const wchar_t*t,DWORD s,int x,int y,int w,int hh,HWND p,int id){return CreateWindowExW(0,c,t,WS_CHILD|WS_VISIBLE|s,x,y,w,hh,p,(HMENU)(INT_PTR)id,GetModuleHandle(0),0);}
static void openDlg(){ if(D)return; logf_("ctrl+s");
 D=CreateWindowExW(WS_EX_DLGMODALFRAME,L"SJDLG",L"저장",WS_POPUP|WS_CAPTION|WS_SYSMENU,300,300,340,260,W,0,GetModuleHandle(0),0);
 mk(L"STATIC",L"파일 형식",0,10,10,200,18,D,10);
 HWND a=mk(L"COMBOBOX",L"",CBS_DROPDOWNLIST|((o_od||o_odx)?CBS_OWNERDRAWFIXED:0),10,30,300,200,D,11);FM=a;ispdf=!(o_ozd||o_xls||o_odx);
 if(o_od||o_odx){SendMessageW(a,CB_ADDSTRING,0,0);SendMessageW(a,CB_SETCURSEL,0,0);}
 else if(o_late)SetTimer(D,7,1500,0);
 else if(o_ozd){const wchar_t*F[]={L"OZ Document(*.ozd)",L"한글 문서(*.hwp)",L"Excel File(*.xls)",L"Adobe PDF File(*.pdf)",L"Text File(*.txt)"};for(int i=0;i<5;i++)SendMessageW(a,CB_ADDSTRING,0,(LPARAM)F[i]);SendMessageW(a,CB_SETCURSEL,0,0);}
 else{SendMessageW(a,CB_ADDSTRING,0,(LPARAM)(o_xls?L"엑셀 File(*.xls)":L"Adobe PDF File(*.pdf)"));SendMessageW(a,CB_SETCURSEL,0,0);}
 HWND b=mk(L"COMBOBOX",L"",(o_od||o_odx)?CBS_DROPDOWNLIST|CBS_OWNERDRAWFIXED:CBS_DROPDOWN,10,80,300,200,D,12);SendMessageW(b,CB_ADDSTRING,0,(o_od||o_odx)?0:(LPARAM)L"Disk File");SendMessageW(b,CB_SETCURSEL,0,0);
 E=mk(L"EDIT",L"",WS_BORDER|ES_AUTOHSCROLL,10,130,210,24,D,13);
 mk(L"BUTTON",L"찾기",0,230,130,80,24,D,14);mk(L"BUTTON",L"옵션",0,10,180,70,24,D,15);mk(L"BUTTON",L"확인",0,150,180,70,24,D,IDOK);mk(L"BUTTON",L"취소",0,230,180,80,24,D,IDCANCEL);
 EnableWindow(W,0);ShowWindow(D,SW_SHOW);SetForegroundWindow(D);}
static LRESULT CALLBACK WP(HWND h,UINT m,WPARAM w,LPARAM l){
 if(m==WM_COMMAND&&LOWORD(w)==100){openDlg();return 0;}
 if(m==WM_TIMER){KillTimer(h,1);EnableWindow(h,1);logf_("loaded");return 0;}
 if(m==WM_CLOSE){if(o_confirm&&MessageBoxW(h,L"종료하시겠습니까?",L"확인",MB_YESNO)!=IDYES)return 0;logf_("closed");DestroyWindow(h);return 0;}
 if(m==WM_DESTROY){PostQuitMessage(0);return 0;}
 return DefWindowProcW(h,m,w,l);}
int WINAPI wWinMain(HINSTANCE i,HINSTANCE q,LPWSTR c,int n){
 int ac;wchar_t**av=CommandLineToArgvW(GetCommandLineW(),&ac);int delay=0;const wchar_t*title=L"오즈 리포트 뷰어";
 for(int k=1;k<ac;k++){if(!wcscmp(av[k],L"ozd"))o_ozd=1;if(!wcscmp(av[k],L"late"))o_late=1;if(!wcscmp(av[k],L"od"))o_od=1;if(!wcscmp(av[k],L"odx"))o_odx=1;if(!wcscmp(av[k],L"noacc"))o_noacc=1;if(!wcscmp(av[k],L"popup"))o_popup=1;if(!wcscmp(av[k],L"xls"))o_xls=1;if(!wcscmp(av[k],L"slow"))o_slow=1;if(!wcscmp(av[k],L"confirm"))o_confirm=1;if(!wcscmp(av[k],L"loading"))o_loading=1;if(!wcscmp(av[k],L"nofile"))o_nofile=1;if(!wcsncmp(av[k],L"delay=",6))delay=_wtoi(av[k]+6);if(!wcsncmp(av[k],L"tag=",4))wcscpy(tag,av[k]+4);if(!wcscmp(av[k],L"other"))title=L"메모장 흉내";}
 Sleep(delay);
 WNDCLASSW a={0};a.lpfnWndProc=WP;a.hInstance=i;a.lpszClassName=L"SJMAIN";a.hbrBackground=(HBRUSH)6;a.hCursor=LoadCursor(0,IDC_ARROW);RegisterClassW(&a);a.lpfnWndProc=DP;a.lpszClassName=L"SJDLG";a.hbrBackground=(HBRUSH)16;RegisterClassW(&a);
 HMENU mn=CreateMenu();AppendMenuW(mn,MF_STRING,1,L"파일(&F)");AppendMenuW(mn,MF_STRING,2,L"보기");
 W=CreateWindowW(L"SJMAIN",title,WS_OVERLAPPEDWINDOW,100,100,700,600,0,mn,i,0);
 if(o_loading){EnableWindow(W,0);SetTimer(W,1,4000,0);}
 ShowWindow(W,SW_SHOW);SetForegroundWindow(W);logf_("open");
 ACCEL ac1={FCONTROL|FVIRTKEY,'S',100};HACCEL t=CreateAcceleratorTableW(&ac1,1);MSG m;
 while(GetMessageW(&m,0,0,0)>0){
  if(m.message==WM_KEYDOWN&&GetKeyState(VK_CONTROL)<0&&m.wParam=='S'){char b[60];sprintf(b,"key-ctrl-s%s",o_noacc?" ignored":"");logf_(b);}
  if(!o_noacc&&TranslateAcceleratorW(W,t,&m))continue;if(D&&IsDialogMessageW(D,&m))continue;TranslateMessage(&m);DispatchMessageW(&m);}
 return 0;}
