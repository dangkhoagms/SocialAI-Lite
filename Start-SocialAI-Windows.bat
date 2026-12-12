@echo off
rem SocialAI Lite - nhan dup de chay tren Windows / Double-click to run on Windows.
rem Lan dau: cai thu vien (vai phut). Cac lan sau: mo app ngay.
rem Dong cua so nay (hoac Ctrl+C) la tat app / Close this window to stop the app.
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title SocialAI Lite

echo === SocialAI Lite ===

rem 1. Node.js 22+
where node >nul 2>&1
if errorlevel 1 (
  echo Chua co Node.js. Hay cai ban LTS o trang vua mo, roi nhan dup file nay lan nua.
  echo Node.js is not installed. Install the LTS version from the page that just opened, then run this file again.
  start "" https://nodejs.org/
  pause
  exit /b 1
)
for /f %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 22 (
  echo Node.js qua cu, can ban 22 tro len. Cai ban LTS o trang vua mo.
  echo Node.js is too old; version 22 or later is required.
  start "" https://nodejs.org/
  pause
  exit /b 1
)

rem 2. File cau hinh
if not exist .env copy .env.example .env >nul

set PORT=8789
for /f "tokens=2 delims==" %%p in ('findstr /b "PORT=" .env') do set PORT=%%p
set URL=http://127.0.0.1:%PORT%

rem 3. Da chay roi thi chi mo trinh duyet
powershell -NoProfile -Command "try { $r = Invoke-RestMethod -TimeoutSec 2 '%URL%/api/health'; if ($r.app -eq 'SocialAI') { exit 0 } else { exit 1 } } catch { exit 1 }"
if not errorlevel 1 (
  echo SocialAI dang chay san - mo %URL%
  start "" %URL%
  exit /b 0
)

rem 4. Thu vien (chi lan dau)
if not exist node_modules (
  echo Dang cai thu vien, lan dau mat vai phut... / Installing dependencies, this takes a few minutes the first time...
  call npm ci --no-audit --no-fund
  if errorlevel 1 (
    echo Cai thu vien loi / Install failed.
    pause
    exit /b 1
  )
)

rem 5. Mo trinh duyet khi app san sang
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 60; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 '%URL%/api/health' | Out-Null; Start-Process '%URL%'; break } catch { Start-Sleep 1 } }"

echo Dang chay o %URL% - giu cua so nay mo. Dong cua so la tat app.
echo Running at %URL% - keep this window open. Closing it stops the app.
node --env-file-if-exists=.env server.js
pause
