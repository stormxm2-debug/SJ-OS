# KB손해보험 고객등록 자동화 워커 — 윈도우 PC 실행 스크립트
# 사용법: 이 파일을 더블클릭하거나, PowerShell 에서 아래 1줄을 실행하세요.
#   powershell -ExecutionPolicy Bypass -File workers\kb-automation\start-kb-worker.ps1
#
# 안전: DRY_RUN 은 .env 에서 직접 false 로 바꾸기 전까지 항상 true 입니다.
param(
  [switch]$Once,
  [switch]$DryRun,
  [switch]$RegisterOnly,
  [switch]$Verbose
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "══════════════════════════════════════════════════════════════"
Write-Host " KB손해보험 고객등록 자동화 워커"
Write-Host "══════════════════════════════════════════════════════════════"

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Host "[첫 실행] .env 파일을 새로 만들었습니다."
  Write-Host "  메모장으로 workers\kb-automation\.env 를 열어 SJ_STAFF_PHONE / SJ_STAFF_PASSWORD /"
  Write-Host "  KB_LOGIN_ID / KB_LOGIN_PASSWORD 를 채운 뒤 이 스크립트를 다시 실행하세요."
  Write-Host "  (DRY_RUN=true 이면 실제 제출·팩스 발송은 하지 않습니다.)"
  Start-Sleep -Seconds 5
  exit 1
}

if (-not (Test-Path "node_modules")) {
  Write-Host "[설치] npm 패키지를 설치합니다 (처음 한 번만)…"
  npm install
  if ($LASTEXITCODE -ne 0) { Write-Host "npm install 실패"; exit 1 }
}

if (-not (Test-Path "dist\index.js")) {
  Write-Host "[빌드] 워커를 빌드합니다…"
  npm run build
  if ($LASTEXITCODE -ne 0) { Write-Host "빌드 실패"; exit 1 }
}

$workerArgs = @()
if ($Once) { $workerArgs += "--once" } else { $workerArgs += "--watch" }
if ($DryRun) { $workerArgs += "--dry-run" }
if ($RegisterOnly) { $workerArgs += "--register-only" }
if ($Verbose) { $workerArgs += "--verbose" }

Write-Host "[실행] node dist\index.js $($workerArgs -join ' ')"
Write-Host "  · 멈추려면 Ctrl+C"
node dist\index.js @workerArgs
