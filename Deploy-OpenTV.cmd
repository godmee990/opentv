@echo off
setlocal
cd /d "%~dp0" || exit /b 1
echo OpenTV 0.1.13 - verify E drive and deploy storyboard updates
node scripts\deploy-opentv-prompts.mjs
set "result=%errorlevel%"
if not "%result%"=="0" echo Deployment failed. See the error above.
pause
exit /b %result%
