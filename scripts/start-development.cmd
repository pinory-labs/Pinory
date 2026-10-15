@echo off
setlocal
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
set "NODE_DIR=%PINORY_NODE_DIR%"
set "COREPACK_CMD=%NODE_DIR%\corepack.cmd"
if not exist "%COREPACK_CMD%" (
  echo Corepack is required for source development. Use a full Node distribution.
  exit /b 1
)
set "USERDATA=%PINORY_HOME%"
set "LOG_DIR=%PINORY_HOME%\logs"
set "SERVER_OUT_LOG=%LOG_DIR%\server-current.out.log"
set "SERVER_ERR_LOG=%LOG_DIR%\server-current.err.log"
cd /d "%ROOT%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-pinory.ps1" -RequireFreePorts
if errorlevel 1 (
  echo Pinory could not clean up the previous runtime or free its ports.
  exit /b 1
)

"%PINORY_NODE%" "%ROOT%\scripts\check-dependencies.mjs" "%ROOT%"
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\prepare-root-dependencies.ps1" -Root "%ROOT%"
  if errorlevel 1 exit /b 1
  call "%COREPACK_CMD%" pnpm install --frozen-lockfile --ignore-scripts --store-dir "%PNPM_STORE_DIR%"
  if errorlevel 1 exit /b 1
)

"%PINORY_NODE%" "%ROOT%\scripts\build-apps.mjs"
if errorlevel 1 exit /b 1

if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
type NUL > "%SERVER_OUT_LOG%"
type NUL > "%SERVER_ERR_LOG%"

start "Pinory Runtime" /min cmd /d /c ""%PINORY_NODE%" --experimental-strip-types "%ROOT%\app\server\server.ts" 1>>"%SERVER_OUT_LOG%" 2>>"%SERVER_ERR_LOG%""
"%PINORY_NODE%" --experimental-strip-types "%ROOT%\scripts\wait-pinory-server.mjs" "http://127.0.0.1:%PINORY_PORT%/api/health" 30000 "%SERVER_OUT_LOG%" "%SERVER_ERR_LOG%"
if errorlevel 1 (
  echo.
  echo Pinory backend failed to start. See logs:
  echo   %SERVER_OUT_LOG%
  echo   %SERVER_ERR_LOG%
  powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-pinory.ps1" >NUL 2>NUL
  exit /b 1
)

"%PINORY_NODE%" "%ROOT%\node_modules\vite\bin\vite.js" --host 0.0.0.0 --port 30142
set "EXIT_CODE=%ERRORLEVEL%"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\stop-pinory.ps1" >NUL 2>NUL

exit /b %EXIT_CODE%
