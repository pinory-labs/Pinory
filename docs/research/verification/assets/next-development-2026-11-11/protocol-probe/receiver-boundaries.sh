#!/bin/sh
set -eu
export RCLONE_WEBDAV_URL=http://pinory-next-boundary-publisher-20261111:8080
export RCLONE_WEBDAV_USER=fixture
export RCLONE_WEBDAV_PASS=$(rclone obscure fixture)
mkdir -p /workspace/source-root/dav
mount --bind /workspace/source-root /workspace/source-root
mount --make-rshared /workspace/source-root
for access in write read hidden; do
  case "$access" in
    write) mode=--bind ;;
    read) mode=--ro-bind ;;
    hidden) mode=--tmpfs ;;
  esac
  if test "$access" = hidden; then
    bwrap --ro-bind / / --proc /proc --dev /dev --tmpfs /workspace/source-root --unshare-user --unshare-pid --unshare-ipc --unshare-uts --unshare-net --uid 65534 --gid 65534 --cap-drop ALL sh -c 'sleep 4; if test -f /workspace/source-root/dav/origin.txt; then echo HIDDEN_VISIBLE=yes; else echo HIDDEN_VISIBLE=no; fi' > /tmp/hidden.log &
  else
    bwrap --ro-bind / / --proc /proc --dev /dev "$mode" /workspace/source-root /workspace/source-root --unshare-user --unshare-pid --unshare-ipc --unshare-uts --unshare-net --uid 65534 --gid 65534 --cap-drop ALL sh -c 'sleep 4; if test -f /workspace/source-root/dav/origin.txt; then echo "$1"_VISIBLE=yes; else echo "$1"_VISIBLE=no; fi; if (printf changed > /workspace/source-root/dav/"$1".txt) 2>/dev/null; then echo "$1"_WRITE=allowed; else echo "$1"_WRITE=denied; fi' view "$access" > "/tmp/$access.log" &
  fi
done
rclone mount :webdav: /workspace/source-root/dav --allow-other --daemon --daemon-wait 10s --timeout 3s --contimeout 2s --low-level-retries 1 --retries 1 --dir-cache-time 1s --buffer-size 1M
wait
cat /tmp/write.log /tmp/read.log /tmp/hidden.log
fusermount3 -u /workspace/source-root/dav
