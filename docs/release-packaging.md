# Release Packaging Notes

This document records the release packaging rules that are easy to forget. Read this before rebuilding Windows or Docker release packages.

## Goal

Release packages must run compiled output, not source TypeScript.

Required runtime entrypoints:

```text
Windows: node build/server/server.js
Docker:  node /app/build/server/server.js
```

Do not ship a release that starts the backend with:

```text
node --experimental-strip-types app/server/server.ts
```

That is a development path, not a release path.

## Build Outputs

`npm run build` must produce both frontend and backend artifacts:

```text
dist/
build/server/server.js
build/server/channel-worker.js
```

The channel worker should prefer the compiled file when it exists:

```text
build/server/channel-worker.js
```

Only development should fall back to:

```text
app/core/channel/worker.ts
```

## Windows Package

The Windows normal release is not a portable runtime bundle.

Include:

```text
build/
dist/
docs/
node_modules/
resources/
scripts/
package.json
package-lock.json
README.md
userdata/README.txt
start.cmd
stop.cmd
README_RELEASE.txt
```

Exclude:

```text
app/
runtime/
docs/reference/
real userdata/
```

Do not exclude `resources/extensions/mempalace/vendor` from the Windows package when it is present. It belongs to the built-in MemPalace plugin, not to the root `runtime/` layer. The plugin can still be overridden with `plugins.entries.mempalace.config.command`.

## Docker Package

The Docker release zip should contain:

```text
docker-compose.yml
README_RELEASE.txt
piagentui-v<version>.tar
```

If it contains `BUILD_IMAGE.txt` instead of `piagentui-v<version>.tar`, the Docker image export failed and the package is incomplete.

Before exporting the image, the script must build the image first:

```text
docker compose build
docker tag piagentui-piagentui:latest piagentui:<version>
docker save -o piagentui-v<version>.tar piagentui:<version>
```

Do not export a stale image just because one already exists locally.

## WSL Path Trap

On this machine, the default PATH `wsl.exe` may resolve to a Windows system entry that shows the "update WSL kernel" prompt. The working executable is:

```text
C:\Program Files\WSL\wsl.exe
```

The packaging script should prefer:

```text
PIAGENTUI_WSL_EXE
C:\Program Files\WSL\wsl.exe
```

It should not automatically fall back to `C:\Windows\System32\wsl.exe`.

When running manually:

```powershell
$env:PIAGENTUI_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

## Verification Checklist

After packaging, verify Windows zip contents:

```powershell
tar -tf release\PiAgentUI-win-v<version>.zip
```

Expected:

```text
build/server/server.js
build/server/channel-worker.js
dist/index.html
userdata/README.txt
```

Unexpected:

```text
app/
runtime/
real userdata files
```

Verify Docker zip contents:

```powershell
tar -tf release\PiAgentUI-docker-v<version>.zip
```

Expected:

```text
piagentui-v<version>.tar
docker-compose.yml
README_RELEASE.txt
```

Unexpected:

```text
BUILD_IMAGE.txt
```

## Commands Used

Use project Node first on Windows development machines:

```powershell
$env:PATH = "$(Join-Path (Get-Location) 'runtime\node');$env:PATH"
runtime\node\npm.cmd run check
runtime\node\npm.cmd run build
```

Create release packages:

```powershell
$env:PIAGENTUI_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

If plain `npm` or `node` fails with `Access is denied`, check whether it resolved to the Codex WindowsApps runtime instead of project Node.
