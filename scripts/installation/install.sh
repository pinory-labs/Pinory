#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
dest=${PINORY_BIN_DIR:-"$HOME/.local/bin"}
mkdir -p "$dest"
if [ -L "$dest/pinory" ]; then
  case $(readlink "$dest/pinory") in */scripts/pinory) ;; *) echo "Another command exists at $dest/pinory." >&2; exit 1 ;; esac
elif [ -e "$dest/pinory" ]; then
  echo "Choose a different PINORY_BIN_DIR. A command already exists at $dest/pinory." >&2; exit 1
fi
ln -sfn "$root/scripts/pinory" "$dest/pinory"
echo "Installed $dest/pinory"
if [ -f "$root/pinory-image.tar.gz" ]; then
  printf 'In %s, run: docker load -i pinory-image.tar.gz\nThen run: docker compose up -d\n' "$root"
  exit 0
fi
case ":$PATH:" in
  *":$dest:"*) echo "Run: pinory start" ;;
  *) printf 'Add this directory to your PATH: %s\nYou can start now with "%s/pinory" start\n' "$dest" "$dest" ;;
esac
