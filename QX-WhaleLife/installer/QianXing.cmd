@echo off
pwsh.exe -NoProfile -File "%~dp0QianXing.ps1"
set "qx_rc=%errorlevel%"
pause
exit /b %qx_rc%
