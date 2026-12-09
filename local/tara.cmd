@echo off
rem Recruit Board yerel tarama. Cift tikla. Ilk seferde gerekli araclari kurar (birkac dakika).
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js kurulu degil. https://nodejs.org adresinden LTS surumunu kur, sonra tekrar dene. & pause & exit /b 1)
if not exist node_modules\playwright (
  echo Ilk kurulum yapiliyor...
  call npm install --no-audit --no-fund || (pause & exit /b 1)
  call npx playwright install chromium || (pause & exit /b 1)
)
node local-scrape.mjs %*
pause
