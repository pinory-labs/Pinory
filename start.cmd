@echo off
setlocal

set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
set "NODE_DIR=%ROOT%\runtime\node"
set "NPM_CMD=%NODE_DIR%\npm.cmd"
set "USERDATA=%ROOT%\userdata"

if not exist "%NPM_CMD%" (
  echo Portable npm not found at "%NPM_CMD%".
  echo Run setup first to install PiAgentUI runtime.
  exit /b 1
)

set "PATH=%NODE_DIR%;%PATH%"
if exist "%ROOT%\runtime\python\python.exe" (
  set "PATH=%ROOT%\runtime\python;%ROOT%\runtime\python\Scripts;%PATH%"
)
if exist "%ROOT%\runtime\git\bin\bash.exe" (
  set "PATH=%ROOT%\runtime\git\bin;%ROOT%\runtime\git\cmd;%ROOT%\runtime\git\usr\bin;%PATH%"
)
if exist "%ROOT%\resources\tools\win32\bin" (
  set "PATH=%ROOT%\resources\tools\win32\bin;%PATH%"
)
set "NPM_CONFIG_CACHE=%USERDATA%\tool-cache\npm-cache"
set "NPM_CONFIG_PREFIX=%USERDATA%\tool-cache\npm-global"
set "COREPACK_HOME=%USERDATA%\tool-cache\corepack"
set "PIAGENTUI_HOST=0.0.0.0"
set "PIAGENTUI_PORT=30143"
set "NEXT_TELEMETRY_DISABLED=1"

cd /d "%ROOT%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-piagentui.ps1" >NUL 2>NUL

if not exist "%ROOT%\node_modules" (
  "%NPM_CMD%" install --ignore-scripts
)

start "PiAgentUI Server" /min "%NODE_DIR%\node.exe" --experimental-strip-types "%ROOT%\app\server\server.ts"
"%NODE_DIR%\node.exe" "%ROOT%\node_modules\vite\bin\vite.js" --host 0.0.0.0 --port 30142
set "EXIT_CODE=%ERRORLEVEL%"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-piagentui.ps1" >NUL 2>NUL

exit /b %EXIT_CODE%
