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
resources/tools/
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
reference/
real userdata/
```

Packaged plugins must not depend on excluded `app/` source files. `resources/extensions/**` may import the public host helper under `resources/plugin-runtime/`, but must not import `app/core`, `app/server`, or `app/plugin-api`. The packaging script rejects those imports before creating release archives.

Do not exclude `resources/extensions/mempalace/vendor` from the Windows package when it is present. It belongs to the built-in MemPalace plugin, not to the root `runtime/` layer. The plugin can still be overridden with `plugins.entries.mempalace.config.command`.

Do not exclude `resources/tools/` either. It carries the packaged `fd` and `rg` binaries used by the app runtime.

## Docker Package

The Docker release zip should contain:

```text
docker-compose.yml
README_RELEASE.txt
piagentui-v<version>.tar
```

The exported Docker image itself must include `docs/` and `README.md`, because the runtime system prompt tells the agent to read `docs/README.md` for PiAgentUI behavior. Do not rely on host source files being mounted into the container.

If it contains `BUILD_IMAGE.txt` instead of `piagentui-v<version>.tar`, the Docker image export failed and the package is incomplete.

Before exporting the image, the script must build the image first:

```text
docker compose build
docker tag piagentui-piagentui:latest piagentui:<version>
docker save -o piagentui-v<version>.tar piagentui:<version>
```

Do not export a stale image just because one already exists locally.

The source-tree `docker-compose.yml` is for development and packaging verification. It must mount `./docker-data/userdata` to `/data`, not the Windows runtime `./userdata`. A Linux/WSL/Docker process that reads the Windows `userdata/projects.json` can treat Windows paths as relative POSIX strings and write back corrupted cwd values such as `/mnt/f/.../F:\...`.

The Docker release zip is different: its bundled `docker-compose.yml` mounts the extracted package's own `./userdata` to `/data`. That directory belongs to that Docker installation and starts empty unless the user migrates data intentionally.

## Docker Save Trap

When Docker is only available inside WSL, avoid writing `docker save` directly to a Windows mounted path if it hangs or leaves files such as:

```text
.tmp-piagentui-v<version>.tar*
BUILD_IMAGE.txt
```

Use the WSL filesystem as the temporary target, then copy the completed tar back to the release stage:

```bash
docker save -o /tmp/piagentui-v<version>.tar piagentui:<version>
cp /tmp/piagentui-v<version>.tar /mnt/f/PiAgentUI/release/stage/PiAgentUI-docker-v<version>/piagentui-v<version>.tar
```

The final Docker zip must contain `piagentui-v<version>.tar`, not `.tmp-*` and not `BUILD_IMAGE.txt`.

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
