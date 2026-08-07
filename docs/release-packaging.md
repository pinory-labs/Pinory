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

`pnpm run build` must produce both frontend and backend artifacts:

```text
dist/
build/server/server.js
build/server/channel-worker.js
build/pi-extensions/directory-guard/index.js
build/pi-extensions/mcp-bridge/index.js
build/pi-extensions/media-references/index.js
build/pi-extensions/model-capabilities/index.js
```

The channel worker should prefer the compiled file when it exists:

```text
build/server/channel-worker.js
```

The internal Pi extensions must also use compiled entries in release packages. Only development should fall back to:

```text
app/core/channel/worker.ts
app/core/pi-extensions/*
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
pnpm-lock.yaml
.npmrc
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

`resources/extensions/pi-browser-automation` is a built-in lazy system plugin and must be included with `resources/`. Do not bundle Chrome or fingerprint-chromium with PiAgentUI; the plugin detects an installed browser or downloads its pinned Windows x64/Linux x64 backend only after an explicitly confirmed plugin action. Docker must persist `PIAGENTUI_RUNTIME_DIR` (the release compose uses `/data/runtime`) separately from the project/user data tree.

Do not exclude `resources/extensions/mempalace/vendor` from the Windows package when it is present, but treat it as MemPalace's Python package dependency area, not as a language runtime. Python itself belongs in `runtime/python` for portable starts, or comes from the system `PATH` when no bundled runtime is used. The plugin can still be overridden with `plugins.entries.mempalace.config.command`.

Do not exclude `resources/tools/` either. It carries the packaged `fd` and `rg` binaries used by the app runtime.

`fd` and `rg` should not be downloaded on every package build. The packaging script uses this persistent build cache:

```text
release/tool-cache/pi-coding-agent/win32/bin/
```

The first package build may populate that cache from a real system install, by using `pi-coding-agent`'s `ensureTool()`, or by falling back to GitHub release asset downloads when the GitHub API is rate-limited. Later builds copy the cached binaries into:

```text
PiAgentUI-win-v<version>/resources/tools/win32/bin/
```

The release stage is deleted on every build, so do not use `release/stage/.../resources/tools` as the cache.

## Docker Package

The Docker release zip should contain:

```text
docker-compose.yml
README_RELEASE.txt
piagentui-v<version>.tar
```

The exported Docker image itself must include `docs/` and `README.md`, because the runtime system prompt tells the agent to read `docs/README.md` for PiAgentUI behavior. Do not rely on host source files being mounted into the container.

The packaging script now refuses to create the Docker release zip if image export fails. If you ever see an older or manually created package that contains `BUILD_IMAGE.txt` instead of `piagentui-v<version>.tar`, treat it as incomplete and do not deploy it.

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

Use the WSL filesystem as the temporary target, then copy the completed tar back to the release stage. The packaging script should do this automatically in its WSL fallback path:

```bash
docker save -o /tmp/piagentui-v<version>.tar piagentui:<version>
cp /tmp/piagentui-v<version>.tar /mnt/f/PiAgentUI/release/stage/PiAgentUI-docker-v<version>/piagentui-v<version>.tar
```

The final Docker zip must contain `piagentui-v<version>.tar`, not `.tmp-*` and not `BUILD_IMAGE.txt`.

## WSL Path

This machine has two WSL launchers. Use the newer Store/MSI WSL launcher explicitly:

```text
C:\Program Files\WSL\wsl.exe
```

Do not use the legacy system launcher for release packaging:

```text
C:\Windows\system32\wsl.exe
```

The legacy launcher can report that the WSL2 kernel needs updating even when the newer launcher works. If Docker export is needed, verify the configured launcher first:

```powershell
& "C:\Program Files\WSL\wsl.exe" -l -v
```

If and only if you need the packaging script to use WSL for Docker export, set:

```powershell
$env:PIAGENTUI_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

If `PIAGENTUI_WSL_EXE` is not set, the script should not try to discover a system WSL entry on its own.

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
runtime\node\corepack.cmd pnpm run check
runtime\node\corepack.cmd pnpm run build
```

Create release packages:

```powershell
$env:PIAGENTUI_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

If plain `npm` or `node` fails with `Access is denied`, check whether it resolved to the Codex WindowsApps runtime instead of project Node.

## NAS Update

For routine NAS updates, use the dedicated deployment script instead of manually
creating and extracting the Docker release zip:

```powershell
$env:PIAGENTUI_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-nas.ps1
```

The script:

- prefers a reachable private address resolved from `fnos.local`;
- falls back to a reachable Tailscale address resolved from `fnos`;
- builds and exports the image inside WSL, so the tar does not consume F: drive space;
- uploads to a `.new` path and verifies its byte size before loading it;
- uses `sudo` only for Docker operations and the atomic image tar replacement;
- verifies the running container and `/app/docs/README.md`;
- restores the previous image tag and container if the new container fails verification;
- removes WSL credentials, temporary tar files, failed uploads, and the replaced PiAgentUI image.

The NAS password is requested interactively. For unattended local runs, set it
only for the current process:

```powershell
$env:PIAGENTUI_NAS_PASSWORD = "<password>"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-nas.ps1
Remove-Item Env:PIAGENTUI_NAS_PASSWORD
```

Useful overrides:

```powershell
# Verify route, SSH, deploy directory, and sudo without building or uploading.
powershell -File scripts\deploy-nas.ps1 -PreflightOnly

# Use an explicit endpoint and an already-built piagentui:<version> image.
powershell -File scripts\deploy-nas.ps1 -NasEndpoint 192.168.1.37 -SkipBuild

# Also remove all untagged Docker images on the NAS.
powershell -File scripts\deploy-nas.ps1 -PruneDanglingImages
```

`fnos` can resolve differently between Windows and WSL when Tailscale or a VPN
is active. The script resolves candidates on Windows, probes SSH, prefers LAN,
and passes the selected IP to WSL explicitly.

### Manual fallback

For the Feiniu NAS deployment at:

```text
/vol2/1000/docker/PiAgentUI-docker-v<version>/
```

Preserve these files and directories unless the user explicitly asks to reset the install:

```text
userdata/
.env
docker-compose.yml
```

To update the image, extract the Docker release zip locally and replace only:

```text
piagentui-v<version>.tar
```

Then load and restart the compose project on the NAS:

```bash
cd /vol2/1000/docker/PiAgentUI-docker-v<version>
docker load -i piagentui-v<version>.tar
docker compose up -d
```

After restart, verify:

```bash
docker ps --filter name=piagentui
docker exec piagentui test -f /app/docs/README.md
```
