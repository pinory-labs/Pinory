@echo off
setlocal

set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
set "NODE_DIR=%ROOT%\runtime\node"
set "COREPACK_CMD=%NODE_DIR%\corepack.cmd"
set "USERDATA=%ROOT%\userdata"
set "RUNTIME_HOME=%USERDATA%\runtime-home"
if not defined PINORY_CACHE_DIR if defined PIAGENTUI_CACHE_DIR set "PINORY_CACHE_DIR=%PIAGENTUI_CACHE_DIR%"
if not defined PINORY_CACHE_DIR set "PINORY_CACHE_DIR=%USERDATA%\.pi\cache"
set "LOG_DIR=%USERDATA%\logs"
set "SERVER_OUT_LOG=%LOG_DIR%\server-current.out.log"
set "SERVER_ERR_LOG=%LOG_DIR%\server-current.err.log"

if not exist "%COREPACK_CMD%" (
  echo Portable Corepack not found at "%COREPACK_CMD%".
  echo Run setup first to install Pinory runtime.
  exit /b 1
)

set "PATH=%NODE_DIR%;%PATH%"
if exist "%ROOT%\runtime\python\python.exe" (
  set "PATH=%ROOT%\runtime\python;%ROOT%\runtime\python\Scripts;%PATH%"
  set "PYTHONNOUSERSITE=1"
)
if exist "%ROOT%\runtime\git\bin\bash.exe" (
  set "PATH=%ROOT%\runtime\git\bin;%ROOT%\runtime\git\cmd;%ROOT%\runtime\git\usr\bin;%PATH%"
)
if exist "%ROOT%\resources\tools\win32\bin" (
  set "PATH=%ROOT%\resources\tools\win32\bin;%PATH%"
)
set "PINORY_HOME=%USERDATA%"
set "PINORY_RUNTIME_HOME=%RUNTIME_HOME%"
set "HOME=%RUNTIME_HOME%"
set "USERPROFILE=%RUNTIME_HOME%"
set "APPDATA=%RUNTIME_HOME%\AppData\Roaming"
set "LOCALAPPDATA=%RUNTIME_HOME%\AppData\Local"
set "TEMP=%RUNTIME_HOME%\Temp"
set "TMP=%RUNTIME_HOME%\Temp"
set "TMPDIR=%RUNTIME_HOME%\Temp"
set "XDG_CONFIG_HOME=%RUNTIME_HOME%\.config"
set "XDG_CACHE_HOME=%PINORY_CACHE_DIR%\xdg"
set "XDG_DATA_HOME=%RUNTIME_HOME%\.local\share"
set "COREPACK_HOME=%PINORY_CACHE_DIR%\corepack"
set "NPM_CONFIG_CACHE=%PINORY_CACHE_DIR%\npm-cache"
set "NPM_CONFIG_PREFIX=%RUNTIME_HOME%\npm-global"
set "NPM_CONFIG_STORE_DIR=%PINORY_CACHE_DIR%\pnpm-store"
set "PIP_CACHE_DIR=%PINORY_CACHE_DIR%\pip-cache"
set "PNPM_STORE_DIR=%PINORY_CACHE_DIR%\pnpm-store"
set "PINORY_HOST=0.0.0.0"
set "PINORY_PORT=30143"
set "NEXT_TELEMETRY_DISABLED=1"

cd /d "%ROOT%"
if not exist "%APPDATA%" mkdir "%APPDATA%"
if not exist "%LOCALAPPDATA%" mkdir "%LOCALAPPDATA%"
if not exist "%TEMP%" mkdir "%TEMP%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-piagentui.ps1" -RequireFreePorts
if errorlevel 1 (
  echo Pinory could not clean up the previous runtime or free its ports.
  exit /b 1
)

if not exist "%ROOT%\node_modules\.modules.yaml" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\prepare-root-dependencies.ps1" -Root "%ROOT%"
  if errorlevel 1 exit /b 1
  call "%COREPACK_CMD%" pnpm install --frozen-lockfile --ignore-scripts --store-dir "%PNPM_STORE_DIR%"
  if errorlevel 1 exit /b 1
)

if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
type NUL > "%SERVER_OUT_LOG%"
type NUL > "%SERVER_ERR_LOG%"

start "Pinory Runtime" /min cmd /d /c ""%NODE_DIR%\node.exe" --experimental-strip-types "%ROOT%\app\server\server.ts" 1>>"%SERVER_OUT_LOG%" 2>>"%SERVER_ERR_LOG%""
"%NODE_DIR%\node.exe" --experimental-strip-types "%ROOT%\scripts\wait-piagentui-server.mjs" "http://127.0.0.1:%PINORY_PORT%/api/health" 30000 "%SERVER_OUT_LOG%" "%SERVER_ERR_LOG%"
if errorlevel 1 (
  echo.
  echo Pinory backend failed to start. See logs:
  echo   %SERVER_OUT_LOG%
  echo   %SERVER_ERR_LOG%
  powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-piagentui.ps1" >NUL 2>NUL
  exit /b 1
)

"%NODE_DIR%\node.exe" "%ROOT%\node_modules\vite\bin\vite.js" --host 0.0.0.0 --port 30142
set "EXIT_CODE=%ERRORLEVEL%"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-piagentui.ps1" >NUL 2>NUL

exit /b %EXIT_CODE%
