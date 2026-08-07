#!/usr/bin/env sh
set -eu

export PIAGENTUI_HOME="${PIAGENTUI_HOME:-/data}"
export PIAGENTUI_RUNTIME_DIR="${PIAGENTUI_RUNTIME_DIR:-/data/runtime}"
export PIAGENTUI_HOST="${PIAGENTUI_HOST:-0.0.0.0}"
export PIAGENTUI_PORT="${PIAGENTUI_PORT:-30143}"
export PI_OFFLINE="${PI_OFFLINE:-1}"
export PI_SKIP_VERSION_CHECK="${PI_SKIP_VERSION_CHECK:-1}"

mkdir -p "$PIAGENTUI_HOME"
exec node /app/build/server/server.js
