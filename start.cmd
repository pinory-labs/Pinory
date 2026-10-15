@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-pinory.ps1" -Development
exit /b %ERRORLEVEL%
