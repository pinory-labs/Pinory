# Pinory operator CLI

**English** · [简体中文](cli.zh-CN.md)

Use the CLI to maintain a Pinory host, including when its web interface is down. After installing the command, run it from any directory. See [installation](releasing.md).

```powershell
pinory start
pinory status
pinory logs --follow
pinory --remote ops@nas --remote-root /srv/pinory doctor
```

Native releases use the Node installation under `runtime/node`. The Docker release does not bundle a host Node: you only need Node.js 22.21.1+ on the host to use the optional Pinory CLI. Compose can manage the service without it. From source, run `node scripts/pinory-cli.mjs`. Inside a Pinory image, use `pinory status` or `pinory doctor`. Run lifecycle and log commands on the Docker host so they also work when the container is stopped.

| Command | What it tells you or changes |
| --- | --- |
| `account-status` | Shows the identity database path, login mode, and whether an account is linked. Read-only; supports `--json`. Use it before recovery. |
| `recover-owner` | Resets the local owner's password in an interactive terminal. You can also change the sign-in name. |
| `status` / `health` | Probes the Pinory authentication endpoint without credentials. Under Compose or systemd, both the selected service and the HTTP response must be healthy. |
| `doctor` | Checks the same readiness plus deployment configuration, or local installation paths for a directly launched host. Read-only; does not enumerate projects, start extensions or contact a model. |
| `logs` | Reads Compose logs, the systemd journal, or local host log files. `--lines 50` limits the tail; `--follow` streams until interrupted. `--stderr` selects the local error file, or journal entries of error priority and above; Compose does not support this filter. |
| `start`, `stop`, `restart` | Acts on the selected installation, Compose service or unit. Start and restart wait for Pinory readiness. Stop preserves data and Compose volumes. |
| `version`, `--help` | Shows the **local** CLI version and Node version, or usage. Neither contacts SSH. |

## Choose the installation

SSH defaults to **Docker Compose**. `--remote-root` defaults to `/opt/pinory`, `--compose-file` to `docker-compose.yml` in that directory and `--service` to `pinory`. Use `--port` for the HTTP port **on the target host** (default `30143`); configure the SSH port, key and jump host in the usual SSH host alias. Systemd defaults to `pinory.service`; add `--user-unit` for the SSH user's unit instead of a system unit.

```bash
node scripts/pinory-cli.mjs --remote ops@nas --remote-root /srv/pinory --port 30443 status --json
node scripts/pinory-cli.mjs --remote pinory-prod --deployment systemd --unit pinory.service restart
```

The operator machine needs an SSH client. On Windows, the wrapper can use the SSH client shipped with Git if `ssh.exe` is not on `PATH`. To select an executable explicitly set `PINORY_SSH` to its path. Verify the host key and set up key or agent authentication once with ordinary `ssh`. The CLI uses noninteractive SSH. The target needs Compose or systemd, `curl` for readiness, and an account already authorized for the requested operation. Pinory does not install a remote daemon, forward credentials or elevate privileges.

Locally, automatic selection checks for a container, the Windows launcher, a configured Linux `PINORY_SYSTEMD_UNIT`, then a Compose file; otherwise it uses native process tracking. Select `--deployment docker|systemd|windows|native` explicitly when several installations share a machine. Windows lifecycle operations act on the **installation directory**; a port selects the readiness probe, not a separate process to stop. On Linux/macOS, native stop/restart require a matching CLI-owned PID record. `--root` selects a local installation; `--home` selects its native data directory. Remote commands never use the operator machine's data directory.

## Automation and limits

Use `--json` for scripts; `logs --follow --json` writes one JSON event per line. Exit codes: `0` success, `1` service, transport or diagnostic failure, `2` invalid arguments. `--timeout` sets the service-manager command and subsequent readiness wait budgets separately (default 120 seconds each, range 100–300,000 ms). Read-only status and diagnostic probes are capped at five seconds. Following logs has no overall timeout.

## Memory diagnostics

Set `PINORY_MEMORY_DIAGNOSTICS=1` in the Pinory service environment and start or recreate the service. For the Compose file bundled with Pinory, set it in the Compose `.env` file or the launching shell. Read the `[Pinory] memory` lines with `pinory logs --follow` or `docker compose logs -f pinory`. Pinory emits one sample at startup and then once per minute. Unset the variable and restart or recreate the service to turn sampling off.

`rssBytes` covers the Pinory Node process including its worker threads; it does not measure child processes or Docker file cache. The heap fields describe the main thread. `heapAfterObservedMajorGcBytes` is an approximate sample taken when Node reports a natural major collection (`null` before the first such report). Compare several fresh samples after normal use rather than treating a single high RSS as a leak. The history counters distinguish header lookup, index scans, page reads, and estimated cache weight. The sampler does not trigger garbage collection, open a debug port, or record paths or conversation text.

A healthy response means the host is accepting requests. It does not prove a model can answer, a Bot job succeeded, or every extension is healthy. Treat log output as project-sensitive data.

## Check the local account mode

Run `pinory account-status` to check the identity database path, sign-in mode and account binding before recovery. Use `--json` for structured output. For remote Compose, run `pinory --remote ops@nas --remote-root /srv/pinory account-status`. The command reads local state without creating an account database or contacting the account service.

## Recover local sign-in

Run `pinory recover-owner` in the installation terminal. For a native service with a custom data directory, use `pinory --deployment native --home <service-data-directory> recover-owner`. For remote Compose use `pinory --remote ops@nas --remote-root /srv/pinory recover-owner`. For systemd, sign in over SSH and run the command there with the service data directory. Confirm the displayed path, press Enter to keep the current sign-in name, and enter the new password twice. Recovery revokes previous sessions and preserves projects. The command does not accept passwords as arguments or over HTTP.
