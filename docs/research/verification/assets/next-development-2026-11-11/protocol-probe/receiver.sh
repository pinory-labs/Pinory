set -eu
export RCLONE_WEBDAV_URL=http://pinory-next-protocol-publisher-20261111:8080
export RCLONE_WEBDAV_USER=fixture
export RCLONE_WEBDAV_PASS=$(rclone obscure fixture)
mkdir -p /workspace/source-root/dav /workspace/readonly
mount --bind /workspace/source-root /workspace/source-root
mount --make-rshared /workspace/source-root
# Start an ordinary long-lived sandbox before the protocol mount is created.
bwrap --bind / / --bind /workspace /workspace --unshare-user --unshare-pid --unshare-net --uid 65534 --gid 65534 --cap-drop ALL sh -c 'sleep 3; if test -f /workspace/source-root/dav/origin.txt; then echo EXISTING_SANDBOX_SEES_MOUNT=yes; else echo EXISTING_SANDBOX_SEES_MOUNT=no; fi' &
prior=$!
rclone mount :webdav: /workspace/source-root/dav --allow-other --daemon --daemon-wait 10s --timeout 3s --contimeout 2s --low-level-retries 1 --retries 1 --dir-cache-time 1s --buffer-size 1M --log-file /tmp/rclone.log
printf 'NATIVE_READ='
cat /workspace/source-root/dav/origin.txt
printf modified > /workspace/source-root/dav/origin.txt
printf '\nNATIVE_WRITE='
cat /workspace/source-root/dav/origin.txt
rclone mount :webdav: /workspace/readonly --allow-other --read-only --daemon --daemon-wait 10s --timeout 3s --contimeout 2s --low-level-retries 1 --retries 1
if (echo forbidden > /workspace/readonly/rejected.txt) 2>/tmp/readonly.err; then echo READONLY=FAILED; exit 1; else echo READONLY=enforced; fi
wait "$prior"
ps -eo pid,rss,comm | grep rclone
fusermount3 -u /workspace/source-root/dav
fusermount3 -u /workspace/readonly
