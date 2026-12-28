@echo off
setlocal EnableExtensions
chcp 65001 >nul
title SJ-OS 화면 기록
rem  Double-click: record one insurer screen, then open a masked copy in Notepad.
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo  Node.js 가 없습니다. Node.js LTS 를 설치한 뒤 다시 실행하세요.
  goto :end
)
if exist "node_modules" goto :build
echo  처음 실행이라 필요한 파일을 받습니다. 몇 분 걸릴 수 있습니다.
call npm install --no-fund --no-audit
if errorlevel 1 goto :failed
:build
call npm run build >nul
if errorlevel 1 goto :failed
node "dist\record.js" --menu
goto :end
:failed
echo  준비하지 못했습니다. 이 창을 사진으로 찍어 Claude에게 보내 주세요.
:end
echo.
echo  아무 키나 누르면 창을 닫습니다.
pause >nul
endlocal
