#!/usr/bin/env sh
set -eu

export PINORY_HOME="${PINORY_HOME:-/data}"
export PINORY_RUNTIME_DIR="${PINORY_RUNTIME_DIR:-/app/runtime}"
export PINORY_HOST="${PINORY_HOST:-0.0.0.0}"
export PINORY_PORT="${PINORY_PORT:-30143}"
export PI_OFFLINE="${PI_OFFLINE:-1}"
export PI_SKIP_VERSION_CHECK="${PI_SKIP_VERSION_CHECK:-1}"

# Nested Docker uses the NAS host daemon, so image-local /app files need a
# host-visible copy for Worker bind mounts.
PINORY_IMAGE_MIRROR="$PINORY_RUNTIME_DIR/.pinory-image"
PINORY_IMAGE_MIRROR_STAGE="$PINORY_RUNTIME_DIR/.pinory-image.next"
PINORY_IMAGE_MIRROR_PREVIOUS="$PINORY_RUNTIME_DIR/.pinory-image.previous"
PINORY_IMAGE_ASSETS_ID="$(cat /app/.pinory-image-assets-id)"
mkdir -p "$PINORY_RUNTIME_DIR"
node /app/scripts/seed-node-runtime.mjs "$PINORY_RUNTIME_DIR"
if [ ! -e "$PINORY_IMAGE_MIRROR" ] && [ -d "$PINORY_IMAGE_MIRROR_PREVIOUS" ]; then
  mv "$PINORY_IMAGE_MIRROR_PREVIOUS" "$PINORY_IMAGE_MIRROR"
fi
PINORY_MIRROR_ASSETS_ID=""
if [ -f "$PINORY_IMAGE_MIRROR/.assets-id" ]; then
  PINORY_MIRROR_ASSETS_ID="$(cat "$PINORY_IMAGE_MIRROR/.assets-id")"
fi
if [ "$PINORY_MIRROR_ASSETS_ID" != "$PINORY_IMAGE_ASSETS_ID" ] \
  || [ ! -d "$PINORY_IMAGE_MIRROR/build" ] \
  || [ ! -d "$PINORY_IMAGE_MIRROR/resources" ] \
  || [ ! -d "$PINORY_IMAGE_MIRROR/docs" ]; then
  rm -rf "$PINORY_IMAGE_MIRROR_STAGE"
  mkdir -p "$PINORY_IMAGE_MIRROR_STAGE"
  cp -a /app/build "$PINORY_IMAGE_MIRROR_STAGE/build"
  cp -a /app/resources "$PINORY_IMAGE_MIRROR_STAGE/resources"
  cp -a /app/docs "$PINORY_IMAGE_MIRROR_STAGE/docs"
  printf '%s\n' "$PINORY_IMAGE_ASSETS_ID" > "$PINORY_IMAGE_MIRROR_STAGE/.assets-id"
  # cp -a preserves private 0700 directories; Workers run as UID 65532.
  chmod -R a+rX "$PINORY_IMAGE_MIRROR_STAGE"
  rm -rf "$PINORY_IMAGE_MIRROR_PREVIOUS"
  if [ -e "$PINORY_IMAGE_MIRROR" ]; then
    mv "$PINORY_IMAGE_MIRROR" "$PINORY_IMAGE_MIRROR_PREVIOUS"
  fi
  if mv "$PINORY_IMAGE_MIRROR_STAGE" "$PINORY_IMAGE_MIRROR"; then
    rm -rf "$PINORY_IMAGE_MIRROR_PREVIOUS"
  else
    if [ ! -e "$PINORY_IMAGE_MIRROR" ] && [ -e "$PINORY_IMAGE_MIRROR_PREVIOUS" ]; then
      mv "$PINORY_IMAGE_MIRROR_PREVIOUS" "$PINORY_IMAGE_MIRROR"
    fi
    exit 1
  fi
else
  rm -rf "$PINORY_IMAGE_MIRROR_PREVIOUS"
fi
export PINORY_HOST_APP_DIR="${PINORY_HOST_RUNTIME_DIR:-$PINORY_RUNTIME_DIR}/.pinory-image"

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
