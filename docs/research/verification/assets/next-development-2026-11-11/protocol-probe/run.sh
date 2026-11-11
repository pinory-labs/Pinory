set -eu
base=/tmp/pinory-next-protocol-20261111
mkdir -p "$base/export" "$base/project"
printf original > "$base/export/origin.txt"
cleanup() { docker rm -f pinory-next-protocol-receiver-20261111 pinory-next-protocol-publisher-20261111 >/dev/null 2>&1 || true; docker network rm pinory-next-protocol-net-20261111 >/dev/null 2>&1 || true; }
trap cleanup EXIT
network=$(docker network create pinory-next-protocol-net-20261111)
docker run -d --name pinory-next-protocol-publisher-20261111 --network "$network" --mount "type=bind,src=$base/export,dst=/export" --entrypoint rclone pinory-next-protocol-test:20261111 serve webdav /export --addr :8080 --user fixture --pass fixture >/dev/null
docker run --rm --name pinory-next-protocol-receiver-20261111 --network "$network" --cap-add SYS_ADMIN --device /dev/fuse --security-opt apparmor=unconfined --security-opt seccomp=unconfined --mount "type=bind,src=$base/project,dst=/workspace" --mount type=bind,src=/mnt/e/pinory-next-validation/20261111/protocol/receiver.sh,dst=/probe.sh,readonly --entrypoint sh pinory-next-protocol-test:20261111 /probe.sh
printf '\nPUBLISHER_ORIGINAL='
cat "$base/export/origin.txt"
