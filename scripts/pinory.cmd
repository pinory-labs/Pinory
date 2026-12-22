@echo off
setlocal
set "PINORY_ROOT=%~dp0.."
if not defined PINORY_NODE (
  for /f "usebackq delims=" %%N in (`powershell.exe -NoProfile -Command "$root=(Resolve-Path $env:PINORY_ROOT).Path; $arch=if($env:PROCESSOR_ARCHITECTURE -eq 'ARM64'){'arm64'}else{'x64'}; Get-ChildItem (Join-Path $root 'runtime\node') -Directory -ErrorAction SilentlyContinue | Where-Object Name -Match '^\d+\.\d+\.\d+$' | Sort-Object { [version]$_.Name } -Descending | ForEach-Object { $node=Join-Path $_.FullName \"win32-$arch\node.exe\"; if(Test-Path -LiteralPath $node) { $version=(& $node --version 2>$null); if($LASTEXITCODE -eq 0 -and [version]$version.TrimStart('v') -ge [version]'22.21.1') { $node; break } } }"`) do set "PINORY_NODE=%%N"
)
if not defined PINORY_NODE (
  for /f "delims=" %%N in ('where.exe node 2^>nul') do if not defined PINORY_NODE set "PINORY_NODE=%%N"
)
if not defined PINORY_NODE (
  echo Pinory CLI requires Node.js 22.21.1 or later. To start the Docker package without it, use docker load and docker compose.
  exit /b 1
)
"%PINORY_NODE%" "%PINORY_ROOT%\scripts\pinory-cli.mjs" %*
exit /b %ERRORLEVEL%
