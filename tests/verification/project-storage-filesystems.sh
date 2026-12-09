#!/usr/bin/env bash
# Run as root inside a private mount namespace. Creates only disposable sparse images.
set -euo pipefail
cd "$(dirname "$0")/../.."
case ${1:-} in ext4|xfs|btrfs) format=$1;; *) exit 2;; esac
if [[ ${2:-} != private ]]; then exec unshare --mount --propagation private bash "$0" "$format" private; fi
umask 077
fixture=$(mktemp -d /tmp/pinory-quota-test.XXXXXXXX)
disk=$fixture/test.img
pool=$fixture/mount
cleanup() {
  if mountpoint -q "$pool"; then umount "$pool" || return 1; fi
  rm -f -- "$disk"; rmdir "$pool" "$fixture"
}
trap cleanup EXIT
mkdir "$pool"
truncate -s 768M "$disk"
case $format in
  ext4) mkfs.ext4 -q -O quota,project -E quotatype=prjquota "$disk";;
  xfs) mkfs.xfs -q "$disk";;
  btrfs) mkfs.btrfs -q "$disk";;
esac
if [[ $format = btrfs ]]; then
  mount -o loop "$disk" "$pool"
  PINORY_TEST_ACTIVATION_MOUNT="$pool" node --experimental-strip-types --test app/core/control-plane/storage-pool-activation.test.ts
else
  mount -o loop,prjquota "$disk" "$pool"
  PINORY_TEST_EXEMPT=1 PINORY_TEST_DIRECTORY_POOL="$pool" node --experimental-strip-types --test app/core/control-plane/directory-project-storage.integration.test.ts
  PINORY_TEST_DIRECTORY_POOL="$pool" setpriv --bounding-set=-sys_resource node --experimental-strip-types --test app/core/control-plane/directory-project-storage.integration.test.ts
  mkdir "$pool/service"
  PINORY_TEST_DIRECTORY_POOL="$pool" PINORY_HOME="$pool/service" setpriv --bounding-set=-sys_resource node --experimental-strip-types --test --test-name-pattern="managed provisioning" app/core/control-plane/btrfs-project-storage.integration.test.ts
  if [[ $format = xfs ]]; then
    umount "$pool"; mount -o loop,noquota "$disk" "$pool"
    PINORY_TEST_QUOTA_OFF=1 PINORY_TEST_DIRECTORY_POOL="$pool" setpriv --bounding-set=-sys_resource node --experimental-strip-types --test app/core/control-plane/directory-project-storage.integration.test.ts
  fi
fi
