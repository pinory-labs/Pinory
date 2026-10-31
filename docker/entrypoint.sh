#!/usr/bin/env sh
set -eu

export PINORY_HOME="${PINORY_HOME:-/data}"
export PINORY_RUNTIME_DIR="${PINORY_RUNTIME_DIR:-/app/runtime}"
export PINORY_HOST="${PINORY_HOST:-0.0.0.0}"
export PINORY_PORT="${PINORY_PORT:-30143}"
export PI_OFFLINE="${PI_OFFLINE:-1}"
export PI_SKIP_VERSION_CHECK="${PI_SKIP_VERSION_CHECK:-1}"

# When the Docker socket is exposed, nested containers are created by the
# host daemon. Tell the server the host-side paths for the two bind mounts so
# their sources are valid to that daemon.
if command -v docker >/dev/null 2>&1 && [ -n "${HOSTNAME:-}" ]; then
  PINORY_HOST_DATA_DIR="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination \"/data\"}}{{.Source}}{{end}}{{end}}' "$HOSTNAME" 2>/dev/null || true)"
  PINORY_HOST_RUNTIME_DIR="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination \"/app/runtime\"}}{{.Source}}{{end}}{{end}}' "$HOSTNAME" 2>/dev/null || true)"
  [ -n "$PINORY_HOST_DATA_DIR" ] && export PINORY_HOST_DATA_DIR
  [ -n "$PINORY_HOST_RUNTIME_DIR" ] && export PINORY_HOST_RUNTIME_DIR
fi

if [ "$#" -gt 0 ]; then
  exec "$@"
fi
mkdir -p "$PINORY_HOME"
exec node /app/build/server/server.js
