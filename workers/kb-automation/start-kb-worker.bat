@echo off
setlocal EnableExtensions
chcp 65001 >nul
title SJ-OS KB Worker
rem ============================================================================
rem  SJ-OS KB-automation worker - one-click start (NO secrets are printed)
rem   1) git pull --ff-only origin main   (best effort; offline = keep going)
rem   2) npm install / npm run build      (only when needed)
rem   3) already running? -> exit         (never start a second copy)
rem   4) node dist\index.js --watch       (output appended to worker.log,
rem                                         restart 10s; stop if code 2)
rem   Stop : create "worker.stop" in this folder, or just close the window.
rem ============================================================================

set "RC=0"
set "WORKER_DIR=%~dp0"
if "%WORKER_DIR:~-1%"=="\" set "WORKER_DIR=%WORKER_DIR:~0,-1%"
for %%I in ("%WORKER_DIR%\..\..") do set "REPO_ROOT=%%~fI"
set "LOG_FILE=%WORKER_DIR%\worker.log"
set "LOCK_DIR=%WORKER_DIR%\.worker.lock"
set "STOP_FILE=%WORKER_DIR%\worker.stop"

call :log "=============================================================="
call :log "SJ-OS KB worker - start script"
call :log "worker: %WORKER_DIR%"

cd /d "%WORKER_DIR%"
if errorlevel 1 (
  echo [ERROR] cannot enter worker folder: %WORKER_DIR%
  exit /b 1
)

rem --- 0) pause switch --------------------------------------------------------
if exist "%STOP_FILE%" (
  call :log "worker.stop 파일이 있어 시작하지 않습니다. 다시 켜려면 이 파일을 지우세요."
  exit /b 0
)

rem --- 1) already running? (node.exe whose command line has kb-automation\dist\index.js)
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*kb-automation*dist\index.js*' }).Count -gt 0) { exit 10 } else { exit 0 }"
if errorlevel 10 (
  call :log "이미 KB 워커가 실행 중입니다. 두 번 실행하지 않고 종료합니다."
  exit /b 0
)

rem --- 1b) lock folder - protects against a double double-click race ----------
if exist "%LOCK_DIR%" rmdir /s /q "%LOCK_DIR%" >nul 2>&1
mkdir "%LOCK_DIR%" >nul 2>&1
if errorlevel 1 (
  call :log "다른 시작 스크립트가 이미 실행 중입니다. 종료합니다."
  exit /b 0
)

rem --- 2) node available? -----------------------------------------------------
where node >nul 2>&1
if errorlevel 1 (
  call :log "ERROR: node 를 찾을 수 없습니다. Node.js LTS 를 설치한 뒤 다시 실행하세요."
  set "RC=1"
  goto :cleanup
)

rem --- 3) git pull --ff-only origin main (best effort) ------------------------
if not exist "%REPO_ROOT%\.git" (
  call :log "WARN: .git 폴더가 없어 git pull 을 건너뜁니다."
  goto :after_pull
)
where git >nul 2>&1
if errorlevel 1 (
  call :log "WARN: git 을 찾을 수 없어 git pull 을 건너뜁니다."
  goto :after_pull
)
call :log "git pull --ff-only origin main ..."
set "GIT_TERMINAL_PROMPT=0"
pushd "%REPO_ROOT%"
git pull --ff-only origin main >> "%LOG_FILE%" 2>&1
if errorlevel 1 (
  call :log "WARN: git pull 실패 - 지금 있는 파일 그대로 계속합니다."
) else (
  call :log "git pull OK"
)
popd
rem  NOTE: git pull can replace this very file while it runs, and cmd continues at the
rem        same byte offset. Never change the byte length of anything above this line.
:after_pull
cd /d "%WORKER_DIR%"

rem --- 4) .env check - only presence + DRY_RUN flag, never any value ----------
if not exist "%WORKER_DIR%\.env" (
  call :log "ERROR: .env 파일이 없습니다. .env.example 을 복사해 .env 를 만들고 값을 채우세요."
  call :log "       copy .env.example .env   그 뒤 notepad .env"
  set "RC=1"
  goto :cleanup
)
set "DRY_FLAG=DRY_RUN=false 또는 미설정"
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Select-String -LiteralPath '%WORKER_DIR%\.env' -Pattern '^\s*DRY_RUN\s*=\s*\W?true' -CaseSensitive:$false -Quiet) { exit 10 } else { exit 0 }"
if errorlevel 10 set "DRY_FLAG=DRY_RUN=true (시험 모드)"
set "FLOW_FLAG=kb-flow.json=없음"
if exist "%WORKER_DIR%\kb-flow.json" set "FLOW_FLAG=kb-flow.json=있음"
set "INS_FLAG=insurers.config.json=없음"
if exist "%WORKER_DIR%\insurers.config.json" set "INS_FLAG=insurers.config.json=있음"

rem --- 5) install dependencies (first time only) ------------------------------
if exist "%WORKER_DIR%\node_modules" goto :after_npm
call :log "node_modules 없음 - npm install 실행 (처음 한 번만, 몇 분 걸릴 수 있음)"
call npm install >> "%LOG_FILE%" 2>&1
if errorlevel 1 (
  call :log "ERROR: npm install 실패 - worker.log 끝부분을 확인하세요."
  set "RC=1"
  goto :cleanup
)
call :log "npm install OK"
:after_npm

rem --- 6) build only when dist is missing or sources are newer ----------------
set "NEED_BUILD=0"
if not exist "%WORKER_DIR%\dist\index.js" set "NEED_BUILD=1"
if "%NEED_BUILD%"=="1" goto :do_build
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=(Get-Item -LiteralPath '%WORKER_DIR%\dist\index.js').LastWriteTimeUtc; $roots=@('%WORKER_DIR%\src','%REPO_ROOT%\src\shared'); $newer=@(Get-ChildItem -LiteralPath $roots -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -gt $d }); $cfg=@('%WORKER_DIR%\package.json','%WORKER_DIR%\tsconfig.json','%WORKER_DIR%\scripts\build.mjs') | Where-Object { (Test-Path -LiteralPath $_) -and ((Get-Item -LiteralPath $_).LastWriteTimeUtc -gt $d) }; if ($newer.Count -gt 0 -or @($cfg).Count -gt 0) { exit 10 } else { exit 0 }"
if errorlevel 10 set "NEED_BUILD=1"
if "%NEED_BUILD%"=="0" goto :after_build
:do_build
call :log "소스가 바뀌었거나 빌드가 없어 npm run build 를 실행합니다."
call npm run build >> "%LOG_FILE%" 2>&1
if errorlevel 1 (
  call :log "WARN: npm run build 실패"
  if not exist "%WORKER_DIR%\dist\index.js" (
    call :log "ERROR: dist\index.js 가 없어 시작할 수 없습니다. worker.log 를 확인하세요."
    set "RC=1"
    goto :cleanup
  )
  call :log "WARN: 기존 dist\index.js 로 계속 진행합니다."
) else (
  call :log "빌드 OK"
)
:after_build

call :log "상태: .env=있음  %DRY_FLAG%  %FLOW_FLAG%  %INS_FLAG%  node_modules=있음  dist\index.js=있음"

rem --- 7) run the worker, restart after 10s if it exits unexpectedly ----------
:run_loop
if exist "%STOP_FILE%" (
  call :log "worker.stop 파일이 있어 종료합니다."
  goto :cleanup
)
call :log "워커 시작: node dist\index.js --watch"
node "%WORKER_DIR%\dist\index.js" --watch >> "%LOG_FILE%" 2>&1
set "RC=%ERRORLEVEL%"
call :log "워커가 종료되었습니다 (exit code %RC%)."
if "%RC%"=="2" goto :config_error
if exist "%STOP_FILE%" (
  call :log "worker.stop 파일이 있어 다시 시작하지 않습니다."
  goto :cleanup
)
call :log "10초 뒤 자동으로 다시 시작합니다 (지금 멈추려면 이 창을 닫거나 worker.stop 파일을 만드세요)."
ping -n 11 127.0.0.1 >nul
goto :run_loop

rem --- 8) exit code 2 = settings error - restarting cannot fix it, so stop here
rem      Shows only this run's [ERROR] lines, which the worker logger already masked.
:config_error
title SJ-OS KB Worker - 설정 오류로 멈춤
call :log "설정 오류라서 다시 켜지 않고 멈춥니다. 아래 이유를 고친 뒤 start-kb-worker.bat 을 다시 더블클릭하세요."
echo.
echo  [멈춘 이유]
powershell -NoProfile -ExecutionPolicy Bypass -Command "$run=@(); Get-Content -LiteralPath $env:LOG_FILE -Tail 300 -Encoding UTF8 | ForEach-Object { if ($_.Contains('node dist\index.js --watch')) { $run=@() } else { $run+=$_ } }; $mask='^\[[0-9T:.-]+Z\] \[ERROR\] \[KB\] '; $err=@($run | Where-Object { $_ -match $mask }); if ($err.Count -eq 0) { exit 1 }; $err | ForEach-Object { Write-Host ('  - ' + ($_ -replace $mask,'')) }; exit 0"
if errorlevel 1 echo   - 이유를 찾지 못했습니다. worker.log 끝부분을 확인하세요.
echo.

:cleanup
if exist "%LOCK_DIR%" rmdir /s /q "%LOCK_DIR%" >nul 2>&1
if "%RC%"=="2" (
  echo 아무 키나 누르면 끝냅니다.
  pause >nul
)
endlocal & exit /b %RC%

rem --- logger: console + worker.log with local date/time ----------------------
:log
echo [%DATE% %TIME%] %~1
>>"%LOG_FILE%" echo [%DATE% %TIME%] %~1
exit /b 0
