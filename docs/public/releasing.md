# Install and update Pinory

**English** · [简体中文](releasing.zh-CN.md)

## One-command install

Copy the command for your terminal from the Pinory release site. The examples below use `RELEASE-SITE` as a placeholder until the public download address is announced.

**Windows x64 · PowerShell**

```powershell
irm https://RELEASE-SITE/install.ps1 | iex
```

**Linux x64 · macOS Intel or Apple silicon**

```sh
curl -fsSL https://RELEASE-SITE/install.sh | sh
```

The installer downloads the matching prebuilt archive, verifies its SHA-256, and registers `pinory` for the current user. Node is included. Run `pinory start` when you want to start the host. On Unix, if the installer adds `~/.local/bin` to your shell profile, open a new terminal or start immediately with `~/.local/bin/pinory start`.

For **Docker**, install Docker with Compose first. On Linux or macOS, use `curl -fsSL https://RELEASE-SITE/install.sh | PINORY_INSTALL_MODE=docker sh`. On Windows, use `$env:PINORY_INSTALL_MODE='docker'; irm https://RELEASE-SITE/install.ps1 | iex` in PowerShell. The packaged image targets `linux/amd64`. The first `pinory start` imports it.

The default install directory is `%LOCALAPPDATA%\Programs\Pinory` on Windows and `~/.local/share/pinory` on Unix. Set `PINORY_INSTALL_DIR` to select another absolute path. For a specific release use `/<version>/install.ps1` or `/<version>/install.sh` on the same site. Repeating the command for the same version restores CLI registration. If the destination contains another version, a manual installation or personal files, follow the update instructions below.

## Install from a downloaded archive

Extract the whole archive into a writable directory you intend to keep. Each package includes Node.

| Package | First use |
| --- | --- |
| Windows x64 ZIP | Double-click `Pinory.exe`. It starts Pinory in the background and opens your browser when ready. To register the `pinory` command, run `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1` once in the extracted directory and open a new terminal. |
| Linux x64 tar.gz | Extract with `tar -xzf`, enter the extracted directory and run `./install.sh`. |
| macOS tar.gz | Choose `arm64` for Apple silicon or `x64` for Intel. Extract and run `./install.sh` from that directory. |
| Docker amd64 tar.gz | Install Docker with Compose on the machine running the containers. Extract and run the CLI installer for your host OS. The first `pinory start` imports the bundled Linux image. |

Run `pinory start` and open `http://127.0.0.1:30143`. Use `pinory status` to check readiness, `pinory logs --follow` to watch output, `pinory restart` to restart and `pinory stop` to stop. For Docker, run these on the Docker host. On Linux and macOS the installer links the command into `~/.local/bin`. If it is outside your PATH, run `export PATH="$HOME/.local/bin:$PATH"` and add that line to your shell profile. You can also run `./scripts/pinory` or `.\scripts\pinory.cmd` from the extracted package. See the [CLI guide](cli.md).

## Update

Before updating, find your actual user data directory: the default is `userdata/` under the installation directory, unless `PINORY_HOME` overrides it. Preserve it, your original project directories and any `runtime/` installation you want to reuse. If you extract the release to a new directory, point it at the original data root **before** starting. See [directories](directories.md).

## Docker

The packaged Compose service mounts `./userdata` at `/data` and `./runtime-data` at `/app/runtime`. Stop the old version before upgrading. Keep the same Compose project name, mounts, ports and deployment settings. Register the CLI again if you move the installation. Use a separate control database for each running host.

For a NAS update, verify the target service and its data mount. The updater replaces that service, preserves its configuration and data, and restores the previous version if readiness checks fail. Removing old images does not remove containers, volumes or projects. See [Docker deployment](docker.md).
