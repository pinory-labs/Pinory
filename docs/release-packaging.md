# Release Packaging Notes

This document records the release packaging rules that are easy to forget. Read this before rebuilding Windows or Docker release packages.

## Dependency installation

Use the pinned pnpm version and `pnpm install --frozen-lockfile --ignore-scripts`. Source build inputs include `package.json`, `pnpm-lock.yaml`, `.npmrc` and the referenced files in `patches/`; ordinary and security-runner Docker builds must copy all of them before installing. Currently only `pi-coding-agent` is patched; `pi-ai` uses its official package and host counting uses public request hooks. Patches are committed source changes applied by pnpm, not installed packages or runtime search paths. Build and typecheck scripts verify the source inputs and installed versions before proceeding. Keep patches, their manifest references and lock hashes in the same commit. Preinstalled runtime distributions load the patched packages from `node_modules` and do not need to apply patches at startup.

Source builds install development dependencies as well. Windows staging creates a separate frozen `--prod --ignore-scripts` installation, using the patches only during installation; it never copies or prunes the live development dependency tree. Docker has a separate `production-deps` stage using `pnpm prune --prod --ignore-scripts`; the final image copies that tree. Vite, TypeScript, Vue type checking, Playwright tests and frontend source libraries are not needed in the Node runtime after their UI assets have been bundled. Keep `playwright-core` for Chromium preparation, and verify Apps against an isolated production tree without access to the source `node_modules`.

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
build/server/security-worker.js
build/security/windows-job/win32-x64/supervisor.exe
build/security/windows-job/win32-arm64/supervisor.exe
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

Include these runtime paths explicitly:

```text
build/server/
build/pi-extensions/
build/security/
dist/
docs/
node_modules/
resources/
resources/tools/
scripts/stop-pinory.ps1
scripts/start-pinory.ps1
scripts/launch-pinory.mjs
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
tests/
reports/
runtime/
reference/
real userdata/
```

The native Windows supervisors are copied from `app/core/security/windows-job/` into `build/security/windows-job/` by the server build. Runtime lookup uses the compiled directory in release packages. C source, test fixtures, verification scripts, benchmarks, build tools and `build/tool-cache/` stay out of the package. Copy only the three launcher scripts listed above, not all of `scripts/`. The release health check uses the bundled `build/server/readiness-check.js`, which does not import excluded Core source. The launcher uses an explicit `PINORY_NODE` override or compatible Node in installation-level `runtime`, otherwise downloads and verifies the fixed distribution there. `PINORY_HOME` can be outside the installation; launching must not generate state elsewhere in the source tree.

Packaged Apps, plugins and their shared runtime must not load excluded `app/` source files. Reusable extension helpers live in `resources/extension-runtime/`; Core may reuse them, but they must not load Core implementations. Host authorization, isolation, sessions and model orchestration stay in Core. App business code stays in its own package. Type-only references to host declarations are erased before execution and do not supply runtime implementations.

Every server build runs `scripts/check-extension-boundaries.mjs`, which checks executable dependencies including transitive re-exports. Verify the actual release layout with `node tests/verification/verify-production-apps.mjs`: it starts the compiled server without an `app/` directory, initializes both Apps through MCP, reads their UI resources and exercises file preview/download and task storage. Docker runs the same verification against its final runtime filesystem before publishing the image.

`resources/extensions/pinory-browser` is a built-in lazy system plugin and must be included with `resources/`. Do not bundle Chrome, managed Chromium, or fingerprint-chromium with Pinory. On every platform, ordinary `chrome` mode selects an explicit browser path first, then existing Chromium in `PINORY_RUNTIME_DIR/browsers/chromium`, then system Chrome/Chromium; if none is installed, the first confirmed launch downloads Playwright Chromium into that runtime directory. An explicit CDP URL uses `browser_connect` directly. fingerprint-chromium downloads its pinned, SHA-256-verified Windows x64/Linux x64 build when explicitly requested. Docker binds a `runtime` directory beside `userdata` to `/app/runtime`, outside `/data`.

Bundle `resources/extensions/pinory-memory`. It uses shared Node and requires neither Python nor a separate MCP connection. Exclude the retired `resources/extensions/mempalace` directory from new release packages.

Do not exclude `resources/tools/` either. It carries the packaged `fd` and `rg` binaries used by the app runtime.

`fd` and `rg` should not be downloaded on every package build. The packaging script uses this persistent build cache:

```text
build/tool-cache/pi-coding-agent/win32/bin/
```

The first package build may populate that cache from a real system install, by using `pi-coding-agent`'s `ensureTool()`, or by falling back to GitHub release asset downloads when the GitHub API is rate-limited. Later builds copy the cached binaries into:

```text
Pinory-win-v<version>/resources/tools/win32/bin/
```

The release stage is deleted on every build, so do not use `release/stage/.../resources/tools` as the cache.

## Docker Package

The Docker release zip should contain:

```text
docker-compose.yml
README_RELEASE.txt
pinory-v<version>.tar
```

The exported Docker image itself must include `docs/` and `README.md`, because the runtime system prompt tells the agent to read `docs/README.md` for Pinory behavior. Do not rely on host source files being mounted into the container.

The packaging script now refuses to create the Docker release zip if image export fails. If you ever see an older or manually created package that contains `BUILD_IMAGE.txt` instead of `pinory-v<version>.tar`, treat it as incomplete and do not deploy it.

Before exporting the image, the script must build the image first:

```text
docker compose build
docker tag pinory:local pinory:<version>
docker save -o pinory-v<version>.tar pinory:<version>
```

Do not export a stale image just because one already exists locally.

The source-tree `docker-compose.yml` is for development and packaging verification. It must mount `./docker-data/userdata` to `/data`, not the Windows runtime `./userdata`. A Linux/WSL/Docker process that reads the Windows `userdata/projects.json` can treat Windows paths as relative POSIX strings and write back corrupted cwd values such as `/mnt/f/.../F:\...`.

The Docker release zip is different: its bundled `docker-compose.yml` mounts the extracted package's own `./userdata` to `/data`. That directory belongs to that Docker installation and starts empty unless the user migrates data intentionally.

## Docker Save Trap

When Docker is only available inside WSL, avoid writing `docker save` directly to a Windows mounted path if it hangs or leaves files such as:

```text
.tmp-pinory-v<version>.tar*
BUILD_IMAGE.txt
```

Use the WSL filesystem as the temporary target, then copy the completed tar back to the release stage. The packaging script should do this automatically in its WSL fallback path:

```bash
docker save -o /tmp/pinory-v<version>.tar pinory:<version>
cp /tmp/pinory-v<version>.tar /mnt/f/PiAgentUI/release/stage/Pinory-docker-v<version>/pinory-v<version>.tar
```

The final Docker zip must contain `pinory-v<version>.tar`, not `.tmp-*` and not `BUILD_IMAGE.txt`.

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
$env:PINORY_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

If `PINORY_WSL_EXE` is not set, the script should not try to discover a system WSL entry on its own.

## Verification Checklist

After packaging, verify Windows zip contents:

```powershell
tar -tf release\Pinory-win-v<version>.zip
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
tar -tf release\Pinory-docker-v<version>.zip
```

Expected:

```text
pinory-v<version>.tar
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
$env:PINORY_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

If plain `npm` or `node` fails with `Access is denied`, check whether it resolved to the Codex WindowsApps runtime instead of project Node.

## Docker Image Build and NAS Update

Pinory has three separate steps. Build the image first, then update the NAS from
the completed package. The build scripts only create a package; they do not
restart the production container.

### Recommended: build locally, then update the NAS

The local build is the normal path. It uses the current committed Git revision,
requires a clean worktree, and writes a package under `release/docker/`:

```powershell
$env:PINORY_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-image.ps1 -PassThru
```

Before building, the script directly deletes previous Pinory build package
directories, including their images, source archives, manifests and logs, and
incomplete build packages from the selected output directory. It then removes
unused local Pinory Docker images. It does not back up or move old images
elsewhere. Images used by existing local containers are kept.

The command returns the package manifest path. Pass that manifest to the NAS
updater:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-nas.ps1 `
  -PackagePath "F:\Pinory\release\docker\<package>\manifest.json"
```

The package contains `image.tar.gz`, `source.tar.gz`, `manifest.json` and the
build log. The source archive is the exact clean commit used for the image.
Before replacing the running image, the updater copies that source archive and
manifest to `/vol1/1000/code/pinory` by default. This is the NAS source backup;
it is separate from user data and the runtime directory.

### Alternative: build on the NAS data disk

Use this when transferring a local image is inconvenient. The NAS builder uses
`/vol2/1000/docker/pinory-build` by default, which must be on a data disk rather
than the system disk. It builds in a private Docker daemon, applies no CPU or
memory quota, and never changes the production Pinory container:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-image-nas.ps1 -PassThru
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-nas.ps1 `
  -NasPackagePath "/vol2/1000/docker/pinory-build/packages/<package>"
```

Both build paths require a clean Git worktree and record the exact source commit
in the image. Do not edit or rebuild from an uncommitted worktree.

### What the NAS updater does

`update-nas.ps1` uses `fnos` and the existing deployment directory
`/vol2/1000/docker/pinory` by default. The service, container and image use the
`pinory` name. It stages the package, backs up the committed source, loads the
image, recreates only the Pinory service, and cleans unused Pinory images after
verification. It does not migrate extension data unless
`-MigrateExtensionData` is explicitly requested. The compatibility
`deploy-nas.ps1` entry point forwards to this updater.

Routine updates replace the image and recreate Pinory using the existing
user-data and runtime mounts. They do not back up old images or user data, or copy
user data. Unused old Pinory images are deleted directly after the replacement
passes verification. The clean source archive is still saved as described above;
it contains neither images nor user data. Do not add `-MigrateExtensionData` to a
routine update.

The updater:

- prefers a reachable private address resolved from `fnos.local`;
- falls back to a reachable Tailscale address resolved from `fnos`;
- accepts a completed local package with `-PackagePath` or an existing NAS package with `-NasPackagePath`;
- verifies package sizes, SHA-256 values, image metadata and the source commit before deployment;
- permanently saves each source snapshot with its timestamp, commit and checksum in `/vol1/1000/code/pinory` (overridable with `NasSourceBackupDir`);
- deploys only the exact committed source revision recorded in the package;
- retries local package uploads up to three times and verifies their byte size and SHA-256 before loading;
- uses `sudo` for Docker, source-backup storage and the deployment transaction;
- forces recreation with `--no-build --pull never --force-recreate --no-deps`, so deployment cannot silently fetch another image or restart other services;
- verifies the built/loaded image ID, changed container ID, source commit label, existing mounts, running container, `/app/docs/README.md`, internal `/api/health`, and served frontend asset hashes;
- restores the previous image tag and container if the new container fails verification;
- removes WSL credentials, temporary tar files and failed uploads, then cleans only unused Pinory images.

The script refuses a no-op deployment when the NAS already has the same image ID.
This catches the case where a tag or compose command appears to update while the
running container still uses the previous build. The final output includes the
old and new image/container IDs, source commit, and artifact SHA-256 so the update can
be checked from the command output.

The NAS password is requested interactively. For unattended local runs, set it
only for the current process:

```powershell
$env:PINORY_NAS_PASSWORD = "<password>"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-nas.ps1 `
  -PackagePath "F:\Pinory\release\docker\<package>\manifest.json"
Remove-Item Env:PINORY_NAS_PASSWORD
```

The fixed NAS updater uses the `pinory` service, container and image names. It
preserves the environment file, interpolation, resources, networks, ports and
all non-runtime mounts, including write access and propagation. Runtime tools
from a historical named/anonymous volume are copied after stopping Pinory,
compared with the original, then mounted from `./runtime`. A nonempty conflicting
destination is rejected. The original runtime remains available for rollback;
only its unreferenced volume is removed after success. Userdata is not copied,
rewritten or cleaned by this migration.

The one-time `scripts/rename-nas-directory.sh` moves the historical
`/vol2/1000/docker/PiAgentUI-docker-v0.1.0` directory to the current path. Run it
as root on the NAS before the first update using the new path. It stops only
Pinory, preserves the compose project and exact runtime volume, renames the
directory on the same filesystem, recreates Pinory, verifies all mounts and
the unchanged userdata directory inode, and restores the old path if validation
fails. It refuses to merge into an existing destination.

Source snapshots contain Git-tracked source, scripts and lockfiles, without
userdata, runtime, node_modules or Git history. Each package manifest records
the commit, image identity and SHA-256 checksums. Snapshots remain even when a
deployment fails; no automatic retention cleanup deletes them.

The local updater keeps WSL running throughout the operation so credentials and
temporary staging files survive between commands. It verifies the image config
ID from the save manifest (compatible with classic and containerd image stores),
source revision, recreated container, volume mappings, health endpoint, and
served frontend assets. The source revision label is applied after stable OS
dependencies so a new revision does not reinstall them.

### Old image cleanup

Cleanup runs only after the replacement container passes verification. It uses
`scripts/cleanup-nas-images.sh` and never removes containers, volumes, build cache,
user files, or unrelated services' images. It does not run `docker system prune`,
`docker image prune`, `docker volume prune`, or `docker compose down -v`.

Images must have a Pinory entrypoint and either a Pinory repository tag or the
`io.pinory.source-commit` label. This also identifies untagged images left by
failed deployments. Cleanup preserves the configured image, images referenced
by any running or stopped container, images with unrelated tags, and explicit
`pinory:nas-rollback-*` migration images. It never uses forced image deletion.
Unknown images are left untouched.

To inspect or clean old Pinory images without rebuilding or restarting:

```powershell
# Read-only preview: prints candidates and reasons for keeping protected images.
powershell -File scripts\update-nas.ps1 -PreviewCleanup

# Delete eligible old images; keep the running container and all volumes.
powershell -File scripts\update-nas.ps1 -CleanupOnly
```

The summary reports candidate, removed, and failed image counts. Image sizes
include shared layers and must not be added together as reclaimed disk space.
A cleanup failure after successful deployment prints a warning and does not
roll back the verified container. Retry with `-CleanupOnly`; redeployment is
unnecessary. The former `-PruneDanglingImages` option remains accepted for
compatibility, but cleanup is now automatic and always limited to Pinory.

### Shared runtime directory

The image provides Linux Node and fixed application dependencies. It registers
its Node distribution in `/app/runtime` on startup; Python is an optional managed
component installed there only when needed. The bundled memory plugin requires
no Python dependencies.

Compose binds `./runtime` beside `./userdata` to `/app/runtime`. The updater
migrates historical runtime volumes into that directory, verifying the copy
before switching mounts and removing only the migrated, unreferenced volume
after success. Runtime tools survive image replacement. `/data` independently
holds user data, extension dependencies and third-party configuration. See
[runtime environments](runtime-environments.md).

### Deployment diagnostics

| Symptom | Action |
| --- | --- |
| WSL launcher fails or resolves to a broken system launcher | Use `C:\Program Files\WSL\wsl.exe`, the updater's default, or set `PINORY_WSL_EXE` to a working launcher. |
| Export or credentials disappear between WSL calls | Use the updater's WSL keepalive process; do not split export and upload into unrelated manual invocations. |
| Upload fails | The updater retries the staging file three times; size and SHA-256 checks must pass before loading. Fix connectivity before retrying if all attempts fail. |
| Local and NAS Docker image IDs differ | Containerd may report an index ID while classic Docker reports the config ID. The updater verifies the config digest from the save manifest and the source revision rather than assuming both daemon IDs must match. |
| Mount validation rejects an update | Compare the reported sources, destinations, access and propagation. The runtime may migrate to a verified sibling directory; userdata and all other mounts must retain their settings. |
| Update command finishes but the UI seems unchanged | Check the final source revision, changed container ID, image ID and frontend hash results. Identical running images are rejected as a no-op. Refresh the browser after these checks pass. |
| Public `/api/health` returns 401 | Authentication is expected on external requests. The updater checks health through container loopback; do not disable authentication to make an unauthenticated external probe pass. |

An existing SSH key can be used instead of a password. `SshIdentityFile` is a
path inside the selected WSL distribution. Root SSH needs no `sudo`; other
key-authenticated accounts must already have passwordless Docker deployment
access through `sudo`:

```powershell
powershell -File scripts\deploy-nas.ps1 -NasUser root `
  -NasEndpoint 100.87.243.39 -SshIdentityFile /root/.ssh/id_ed25519_1panel
```

### Explicit extension data migration

When updating an installation that still has the former unprefixed extension
data directories, add `-MigrateExtensionData`. This is a one-time, explicit
maintenance operation; Pinory does not look up old directories at runtime.

```powershell
powershell -File scripts\deploy-nas.ps1 -NasUser root `
  -NasEndpoint 100.87.243.39 -SshIdentityFile /root/.ssh/id_ed25519_1panel `
  -MigrateExtensionData
```

The migration script is `scripts/migrate-nas-extension-data.py`. Its `plan`
command is read-only. It reads registered projects from `userdata/projects.json`
and maps their container `/data/...` paths to the NAS `userdata` volume. Projects
outside that volume, linked data roots, duplicate identities, and conflicting
destination directories are rejected for explicit resolution.

After upload and image loading, deployment stops the containers, backs up all
of `userdata`, and migrates the existing directories:

| Former directory under `.pi/data/` | Current directory |
| --- | --- |
| `mempalace` | `plugin.mempalace` |
| `pi-secrets-local` | `plugin.pi-secrets-local` |
| `pi-browser-automation` / `pinory-browser` | `plugin.pinory-browser` |
| `pi-channels` | `plugin.pi-channels` |
| `pi-knowledge` | `plugin.pi-knowledge` |
| `pi-tasks` / `pinory-tasks` | `app.pinory-tasks` |
| `weidian-price-update` | `skill.weidian-price-update` |
| `workflow-inputs` | `plugin.pinory-browser/workflow-inputs` |

The script also moves task enable/config entries from `plugins.entries.pi-tasks`
to `apps.entries.pinory-tasks`, renames browser entries to
`plugins.entries.pinory-browser`, and updates affected configuration and installed
Skill path references. Unrelated settings and business workflow definitions stay
intact. Credentials are never decrypted or printed. Unmodified data files,
including browser Profiles, are verified with SHA-256 checksums before startup.

Backups remain under `<NasDeployDir>/backups/extension-data-<timestamp>-<id>/`:
`userdata.tar` contains the original volume, `migration.json` records the changes,
and `image-tag` names the retained Docker image. A failed deployment stops the
new container, restores the original userdata and image, then starts the previous
version. It preserves failed-version data as `failed-userdata` in the backup.

For an intentional later rollback, stop the compose services first, run the
saved script's `rollback` command with `--deploy-dir` and `--backup-dir`, restore
the saved image tag to the image configured in compose, then run
`docker compose up -d`. Rollback replaces the active userdata with the backup;
changes made after the update remain in `failed-userdata` for separate recovery.

Useful overrides:

```powershell
# Verify route, SSH, deploy directory, compose image, container/image IDs, and health.
# This does not build, upload, load, or restart anything.
powershell -File scripts\update-nas.ps1 -PreflightOnly

# Use an explicit endpoint with a completed local package.
powershell -File scripts\update-nas.ps1 `
  -NasEndpoint 192.168.1.37 `
  -PackagePath "F:\Pinory\release\docker\<package>\manifest.json"

# Clean old Pinory images without interrupting the running service.
powershell -File scripts\update-nas.ps1 -CleanupOnly
```

Run `-PreflightOnly` first after the NAS task has finished. It reports the
current container state and health, but it cannot infer whether a user's
long-running job is semantically safe to interrupt; deployment should only be
started after that task is confirmed idle. The normal update command is the same
command without `-PreflightOnly`. Do not add `-MigrateExtensionData` unless a
separate data-directory migration has been explicitly requested; routine updates
leave user data untouched.

`-PreflightOnly`, `-PreviewCleanup`, and `-CleanupOnly` are mutually exclusive and
do not require a clean source worktree, build an image, upload an archive, load an
image, or restart a container. Actual updates require either `-PackagePath` or
`-NasPackagePath`; the package revision must match its recorded source commit.

`fnos` can resolve differently between Windows and WSL when Tailscale or a VPN
is active. The script resolves candidates on Windows, probes SSH, prefers LAN,
and passes the selected IP to WSL explicitly.

### Manual fallback

For the Feiniu NAS deployment at:

```text
/vol2/1000/docker/pinory/
```

Preserve these files and directories unless the user explicitly asks to reset the install:

```text
userdata/
runtime/
.env
docker-compose.yml
```

To update the image manually, copy a completed package to the NAS and replace
only:

```text
image.tar.gz
```

Then load and restart the compose project on the NAS:

```bash
cd /vol2/1000/docker/pinory
gzip -dc /path/to/image.tar.gz | docker load
docker compose up -d --no-build --pull never --force-recreate --no-deps pinory
```

After restart, verify:

```bash
docker compose ps pinory
docker compose exec -T pinory test -f /app/docs/README.md
```
