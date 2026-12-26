# Run Pinory on Linux or in Docker

**English** · [简体中文](docker.zh-CN.md)

From the directory containing Pinory's Compose configuration:

```bash
docker compose up --build
```

For remote maintenance, run the operator CLI on the administrator's machine.
It uses the target host's SSH account and only emits fixed Compose or systemd
operations; it never accepts an arbitrary remote shell command:

```bash
pinory --remote admin@nas --remote-root /srv/pinory status --json
pinory --remote admin@nas --remote-root /srv/pinory doctor
pinory --remote admin@nas --remote-root /srv/pinory logs --follow
pinory --remote admin@nas --remote-root /srv/pinory restart
```

The SSH account must already be allowed to run Docker Compose in that directory.
`status` and `doctor` are bounded checks; they do not scan projects or extension
data. Use `logs` carefully because service logs may contain provider diagnostics
or user-supplied text. The full command reference is in [Operator CLI](cli.md).

Check the configured port mapping before opening the web interface. Inside the image `/app` contains the program, `/data` holds `PINORY_HOME`, and `/app/runtime` holds managed runtime components. Preserve the data, project and runtime mounts across image replacement. Do not point simultaneously running instances at the same control database. See [updating](releasing.md).

## Image sources and isolated execution

Where the Pinory service already mounts the Linux host root at `/host`, set
`DOCKER_HOST: unix:///host/run/docker.sock` in its Compose environment and
remove the separate `/var/run/docker.sock:/var/run/docker.sock` mount.
Recreate Pinory once to apply the change. The directory mount lets subsequent
Docker commands use the current socket after the daemon restarts. Isolation
operations still fail while the daemon is unavailable. This setting is for
the trusted Pinory service only; never expose the Docker socket or the host
root to a project container. It does not keep containers alive if Docker
itself stops them.

You can override the Node base image when building:

```bash
PINORY_DOCKER_NODE_IMAGE=node:22-bookworm-slim docker compose up --build
```

The host image and the isolated project runner are separate. A running web service does not prove that the runner image exists or that a project task can start. Prepare and test the runner from host settings, and verify an actual operation in the target project. The project container enforces the configured CPU and memory budget; adding an Agent does not reserve another container. On Windows, Pinory uses the configured WSL Linux distribution's Docker engine. The Docker daemon must be reachable by the account doing the work.

The host image includes the Docker client and Buildx, not a local Docker daemon. On startup it registers the image's Node and npm in `/app/runtime` if that version is absent, so built-in apps and Workers can work without a separate Node download. Extension Python and search tools `rg` and `fd` are managed runtime components. The system Python is for Linux project storage quotas, not for extensions. The image retains Git for project review, and the Linux display libraries and fonts for interactive browser sessions.

## Project storage and mounts

Use the project storage settings to read usage and inspect package bodies, private data and dependencies. Clearing a selected package's project data is distinct from uninstalling it. Built-in and global installation bodies do not count as copies inside every project. A usage snapshot by itself does not enforce a limit.

Recognized legacy chat images and security audit logs count as **Other**. Pinory does not automatically delete them or accept new writes to those legacy locations through the managed file API. Unrecognized files are not automatically deleted either.

Container paths are native to the container. Use project-relative paths in saved records; never pass a Windows drive path into a Linux task as its filesystem location. Changing a mount boundary is different from changing a file inside an already mounted directory. For direct Linux use, the source deployment commands are:

```bash
export PINORY_HOME="${PINORY_HOME:-./userdata}"
export COREPACK_HOME="$PINORY_HOME/.pi/cache/corepack"
node scripts/pnpm.mjs install --frozen-lockfile --ignore-scripts
node scripts/pnpm.mjs run build
PINORY_HOME=/data PINORY_HOST=0.0.0.0 PINORY_PORT=30143 \
  node build/server/server.js
```

See [project paths](project-paths.md), [sandbox adapters](sandbox-adapters.md) and [startup](startup-runtime.md) for the execution environment.
