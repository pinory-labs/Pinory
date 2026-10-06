#!/usr/bin/env sh
set -eu

export PINORY_HOME="${PINORY_HOME:-${PIAGENTUI_HOME:-/data}}"
export PINORY_RUNTIME_DIR="${PINORY_RUNTIME_DIR:-${PIAGENTUI_RUNTIME_DIR:-/data/runtime}}"
export PINORY_HOST="${PINORY_HOST:-${PIAGENTUI_HOST:-0.0.0.0}}"
export PINORY_PORT="${PINORY_PORT:-${PIAGENTUI_PORT:-30143}}"
export PI_OFFLINE="${PI_OFFLINE:-1}"
export PI_SKIP_VERSION_CHECK="${PI_SKIP_VERSION_CHECK:-1}"

if [ "$#" -gt 0 ]; then
  exec "$@"
fi
mkdir -p "$PINORY_HOME"
exec node /app/build/server/server.js
