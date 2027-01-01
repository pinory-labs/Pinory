#!/usr/bin/env bash
# Assemble the Docker release directory from a locally built and checked image.
set -euo pipefail
if [[ $# != 2 ]]; then
  printf 'Usage: %s <local-image> <new-release-directory>\n' "$0" >&2
  exit 2
fi
source_image=$1
output=$2
root=$(cd "$(dirname "$0")/.." && pwd)
for tool in docker jq node pigz; do command -v "$tool" >/dev/null; done
[[ ! -e $output && ! -L $output ]]
version=$(node -p 'require(process.argv[1]).version' "$root/package.json")
[[ $version =~ ^1\.0\.[0-9]{8}$ ]]
read -r id target < <(docker image inspect "$source_image" --format '{{.Id}} {{.Os}}/{{.Architecture}}')
[[ $id =~ ^sha256:[0-9a-f]{64}$ && $target == linux/amd64 ]]
image="pinory:$version-${id:7:12}"
docker image tag "$id" "$image"

stage=$(mktemp -d "$(dirname "$output")/.pinory-docker-archive.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cat >"$stage/docker-compose.yml" <<EOF
services:
  pinory:
    image: $image
    pull_policy: never
    environment:
      PINORY_MEMORY_DIAGNOSTICS: "\${PINORY_MEMORY_DIAGNOSTICS:-0}"
    ports:
      - "\${PINORY_PORT:-30143}:30143"
    volumes:
      - ./userdata:/data
      - ./runtime:/app/runtime
    restart: unless-stopped
EOF
docker image save "$image" | pigz -p 2 -3 >"$stage/pinory-image.tar.gz"
config=$(tar -xOzf "$stage/pinory-image.tar.gz" manifest.json | jq -er --arg image "$image" '
  [.[] | select(.RepoTags | index($image))] | select(length == 1) | .[0].Config
  | capture("^(?:blobs/sha256/(?<blob>[0-9a-f]{64})|(?<legacy>[0-9a-f]{64})\\.json)$") | .blob // .legacy')
[[ $config =~ ^[0-9a-f]{64}$ ]]
jq -n --arg image "$image" --arg id "$id" --arg config "sha256:$config" \
  '{deployment:"docker",image:$image,imageId:$id,imageConfigId:$config}' >"$stage/pinory-install.json"
cp "$root/package.json" "$root/LICENSE" "$stage/"
cp "$root/docs/public/releasing.md" "$stage/INSTALL.md"
cp "$root/docs/public/releasing.zh-CN.md" "$stage/INSTALL.zh-CN.md"
install -m 755 "$root/scripts/installation/install.sh" "$stage/install.sh"
cp "$root/scripts/installation/install.ps1" "$stage/install.ps1"
mkdir "$stage/scripts"
install -m 755 "$root/scripts/pinory" "$stage/scripts/pinory"
cp "$root/scripts/pinory.cmd" "$root/scripts/pinory-cli.mjs" "$stage/scripts/"
mv -nT -- "$stage" "$output"
[[ ! -e $stage ]] || { printf 'Release directory already exists: %s\n' "$output" >&2; exit 1; }
printf '%s\n' "$output"
