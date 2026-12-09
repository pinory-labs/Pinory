# Pinory

**English** · [简体中文](README.zh-CN.md)

Pinory gives you a local workspace for chatting with agents, running apps and working with project files. Its runtime hosts Pi 1.4.0, its web interface runs in a browser, and its SDK lets you build extensions as independent packages. Backends written in other languages can use the versioned Host API. See [the Pi runtime contract](docs/public/pi-runtime.md).

## Start Pinory

For a fresh machine, use the [one-command installer for Windows, Linux, macOS or Docker](docs/public/releasing.md#one-command-install). It downloads the prebuilt release and registers the CLI.

In the Windows release, double-click `Pinory.exe` to open Pinory without a console window. Windows, Linux, macOS and Docker releases also provide `pinory start`, `pinory status`, `pinory logs --follow` and `pinory stop`. The default release address is `http://127.0.0.1:30143`. See [installation and updates](docs/public/releasing.md).

On another device on the same network, open `http://<host-IP>:30143` for a release installation. Pinory can run in a separate window from the home screen. Use **Share → Add to Home Screen** in Safari on [iPhone or iPad](docs/public/iphone.md), or **Add to Home screen / Install app** in Chrome on [Android](docs/public/android.md).

For development on Windows:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-pinory.ps1 -Development
```

The launcher chooses the newest compatible Node installation under `runtime/node/<version>/win32-<arch>`. It requires at least 22.21.1 and downloads and verifies that default version if none is available. Agents use the host's Node version; extensions can declare their own runtime requirements. The default listening addresses are `0.0.0.0:30142` for the frontend and `0.0.0.0:30143` for the backend.

## Sign in

Create the owner account on first launch, with a password of at least six characters. There is no built-in password or sign-in bypass for local users. If you are setting up the owner over the network or through a proxy, enter the one-time code from `userdata/.pi/pinory/owner-setup-code` on the host. Direct loopback setup does not require that code. Pinory removes the file once setup succeeds.

The sign-in cookie lasts 30 days and survives browser and server restarts. Sign out, revoke a device session in account settings, or change the password to invalidate the corresponding session. A temporary network interruption does not clear your open workspace.

To recover local sign-in, use `pinory account-status` to confirm the data directory, then `pinory recover-owner` to reset the password. Recovery revokes previous sessions. See the [operator CLI](docs/public/cli.md) for Windows and SSH commands. Back up the entire data directory. `userdata/.pi/pinory/control.sqlite` stores identities, session records and the project registry. Copying only the main file of a live SQLite database can omit changes in its WAL.

## Find your way around

| Directory | Contents |
| --- | --- |
| `app/` | Host and web interface source |
| `resources/` | Bundled apps, extensions, prompts, skills and themes |
| `docs/public/` | Public guides for users, agents and extension authors |
| `patches/` | Source patches applied during dependency installation |
| `node_modules/` | Program dependencies installed by pnpm |
| `runtime/` | Portable runtime installations |
| `userdata/` | Local configuration, sessions and extension data |

Resources are resolved in this order of precedence: bundled defaults, user overrides, then the current project's `.pi`. Placing a plugin on disk does not enable it: only enabled plugins load.

The [public handbook](docs/public/README.md) covers projects and files, sessions and attachments, model selection, prompts, skills, extension APIs and themes. English is the default. For Simplified Chinese or browser language matching, see [interface language](docs/public/interface-language.md).
