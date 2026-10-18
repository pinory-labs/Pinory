#!/usr/bin/env sh
set -eu

export PINORY_HOME="${PINORY_HOME:-/data}"
export PINORY_RUNTIME_DIR="${PINORY_RUNTIME_DIR:-/app/runtime}"
export PINORY_HOST="${PINORY_HOST:-0.0.0.0}"
export PINORY_PORT="${PINORY_PORT:-30143}"
export PI_OFFLINE="${PI_OFFLINE:-1}"
export PI_SKIP_VERSION_CHECK="${PI_SKIP_VERSION_CHECK:-1}"

if [ "$#" -gt 0 ]; then
  exec "$@"
fi
mkdir -p "$PINORY_HOME"
node_runtime=$(node /app/resources/extension-runtime/bootstrap-node.mjs)
exec "$node_runtime" /app/build/server/server.js
