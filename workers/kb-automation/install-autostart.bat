@echo off
setlocal EnableExtensions
chcp 65001 >nul
title SJ-OS KB Worker - install autostart
rem ============================================================================
rem  SJ-OS KB-automation worker - install Windows Startup shortcut (run ONCE).
rem  Creates %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\SJ-OS-KB-Worker.lnk
rem  pointing to start-kb-worker.bat, launched minimized (WindowStyle 7).
rem  Reads / writes / prints NO .env content.
rem ============================================================================

set "WORKER_DIR=%~dp0"
if "%WORKER_DIR:~-1%"=="\" set "WORKER_DIR=%WORKER_DIR:~0,-1%"
set "TARGET_BAT=%WORKER_DIR%\start-kb-worker.bat"
set "TARGET_DIR=%WORKER_DIR%"

echo ==============================================================
echo  SJ-OS KB 워커 - 윈도우 시작 시 자동 실행 설치 (한 번만 실행)
echo ==============================================================
echo  - 시작 폴더에 SJ-OS-KB-Worker.lnk 바로가기를 만듭니다 (최소화 창).
echo  - .env 값은 읽지도, 쓰지도, 표시하지도 않습니다.
echo.

if not exist "%TARGET_BAT%" (
  echo [ERROR] start-kb-worker.bat 을 찾을 수 없습니다: %TARGET_BAT%
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$startup=[Environment]::GetFolderPath('Startup'); if (-not $startup) { exit 2 }; $lnk=Join-Path $startup 'SJ-OS-KB-Worker.lnk'; $sh=New-Object -ComObject WScript.Shell; $sc=$sh.CreateShortcut($lnk); $sc.TargetPath=$env:TARGET_BAT; $sc.WorkingDirectory=$env:TARGET_DIR; $sc.WindowStyle=7; $sc.Description='SJ-OS KB automation worker'; $sc.Save(); Write-Output ('OK  shortcut: ' + $lnk)"
if errorlevel 1 (
  echo [ERROR] 바로가기를 만들지 못했습니다. PowerShell 권한을 확인하세요.
  pause
  exit /b 1
)

echo.
echo 설치 완료. 이제 PC 를 켤 때마다 최소화된 창으로 자동 시작됩니다.
echo  - 로그 확인 : %WORKER_DIR%\worker.log
echo  - 자동 시작 끄기 : Win+R, shell:startup 입력 후 SJ-OS-KB-Worker.lnk 삭제
echo.

set "ANS="
set /p "ANS=지금 바로 워커를 시작할까요? (Y/N): "
if /i "%ANS:~0,1%"=="Y" (
  echo 워커를 최소화 창으로 시작합니다.
  start "" /min "%TARGET_BAT%"
) else (
  echo 나중에 start-kb-worker.bat 을 더블클릭하면 바로 시작합니다.
)
echo.
pause
endlocal
exit /b 0
