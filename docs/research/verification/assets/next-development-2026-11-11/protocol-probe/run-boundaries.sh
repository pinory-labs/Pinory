#!/bin/sh
set -eu
base=$(mktemp -d /tmp/pinory-next-boundary-20261111-XXXXXX)
cleanup() {
  docker rm -f pinory-next-boundary-receiver-20261111 pinory-next-boundary-publisher-20261111 >/dev/null 2>&1 || true
  docker network rm pinory-next-boundary-net-20261111 >/dev/null 2>&1 || true
  case "$base" in /tmp/pinory-next-boundary-20261111-*) rm -rf -- "$base" ;; esac
}
trap cleanup EXIT
mkdir -p "$base/export" "$base/project"
printf original > "$base/export/origin.txt"
network=$(docker network create pinory-next-boundary-net-20261111)
docker run -d --name pinory-next-boundary-publisher-20261111 --network "$network" --mount "type=bind,src=$base/export,dst=/export" --entrypoint rclone pinory-next-protocol-test:20261111 serve webdav /export --addr :8080 --user fixture --pass fixture >/dev/null
docker run --rm --name pinory-next-boundary-receiver-20261111 --network "$network" --cap-add SYS_ADMIN --device /dev/fuse --security-opt apparmor=unconfined --security-opt seccomp=unconfined --mount "type=bind,src=$base/project,dst=/workspace" --mount type=bind,src=/mnt/e/pinory-next-validation/20261111/protocol/receiver-boundaries.sh,dst=/probe.sh,readonly --entrypoint sh pinory-next-protocol-test:20261111 /probe.sh
