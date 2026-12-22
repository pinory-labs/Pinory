# Install and update Pinory

**English** · [简体中文](releasing.zh-CN.md)

## Download Pinory

Download the archive for your platform and `SHA256SUMS` from the [latest Pinory release](https://github.com/pinory-labs/Pinory/releases/latest). For a specific version, choose its tag from the [release history](https://github.com/pinory-labs/Pinory/releases).

Compare the archive's SHA-256 with its entry in `SHA256SUMS` before extracting it. Use `Get-FileHash` in PowerShell, `sha256sum` on Linux, or `shasum -a 256` on macOS.

## Install from a downloaded archive

Extract the whole archive into a writable directory you intend to keep. Native packages include Node for the host. The Docker package includes Node only inside the Linux image.

| Package | First use |
| --- | --- |
| Windows x64 ZIP | Double-click `Pinory.exe`. It starts Pinory in the background and opens your browser when ready. To register the `pinory` command, run `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1` once in the extracted directory and open a new terminal. |
| Linux x64 / ARM64 tar.gz | Extract with `tar -xzf`, enter the extracted directory and run `./install.sh`. |
| macOS ARM64 tar.gz | Apple silicon only. Extract and run `./install.sh` from that directory. |
| Docker x64 tar.gz | Install Docker with Compose. In the extracted directory, run `docker load -i pinory-image.tar.gz`, then `docker compose up -d`. No host Node is required. |

For native installations, run `pinory start`. Then open `http://127.0.0.1:30143`. Use `pinory status` to check readiness, `pinory logs --follow` to watch output, `pinory restart` to restart and `pinory stop` to stop. With Docker, you can use Compose directly; using the optional `pinory` command on the host requires Node.js 22.21.1 or later. Run the package installer to register the command, or run `./scripts/pinory` or `.\scripts\pinory.cmd` from the extracted directory. On Linux and macOS the installer links the command into `~/.local/bin`, which must be on your PATH. See the [CLI guide](cli.md).

## Update

Before updating, find your actual user data directory: the default is `userdata/` under the installation directory, unless `PINORY_HOME` overrides it. Preserve it, your original project directories and any `runtime/` installation you want to reuse. If you extract the release to a new directory, point it at the original data root **before** starting. See [directories](directories.md).

## Docker

The packaged Compose service mounts `./userdata` at `/data` and `./runtime-data` at `/app/runtime`. Stop the old version before upgrading. Keep the same Compose project name, mounts, ports and deployment settings. Register the CLI again if you move the installation. Use a separate control database for each running host.

For a NAS update, verify the target service and its data mount. The updater replaces that service, preserves its configuration and data, and restores the previous version if readiness checks fail. Removing old images does not remove containers, volumes or projects. See [Docker deployment](docker.md).
