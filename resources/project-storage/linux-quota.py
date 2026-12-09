"""Trusted Pinory host helper. Linux x86_64/aarch64, Python standard library only."""
import contextlib
import ctypes
import errno
import fcntl
import json
import os
import platform
import re
import secrets
import shutil
import stat
import struct
import subprocess
import sys
import time
import uuid


class Unsafe(RuntimeError):
    pass


def require(value, message):
    if not value:
        raise Unsafe(message)


def trusted(path):
    s = os.lstat(path)
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.geteuid()
            and not s.st_mode & 0o022 and os.path.realpath(path) == path, "untrusted storage directory")
    return s


def mount(path):
    rows = json.loads(subprocess.check_output(
        ["/usr/bin/findmnt", "-J", "-T", path, "-o", "UUID,FSTYPE,OPTIONS"],
        env={**os.environ, "LC_ALL": "C"}))["filesystems"]
    require(len(rows) == 1 and rows[0]["fstype"] in ("xfs", "ext4"), "unexpected filesystem")
    return rows[0]


class Pool:
    def __init__(self, path):
        trusted(path)
        self.fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        require(platform.machine() in ("x86_64", "aarch64"), "unsupported Linux ABI")
        self.libc = ctypes.CDLL(None, use_errno=True)

    def quota(self, cmd, project, buf):
        # quotactl_fd binds the operation to this mounted filesystem (Linux 5.14+).
        result = self.libc.syscall(443, self.fd, ctypes.c_uint((cmd << 8) | 2),
                                   ctypes.c_uint(project), ctypes.byref(buf))
        if result == -1:
            err = ctypes.get_errno()
            raise OSError(err, os.strerror(err))

    def enforced(self):
        # struct fs_quota_statv v1; require both project accounting and enforcement.
        buf = ctypes.create_string_buffer(256)
        buf[0] = 1
        self.quota(0x5808, 0, buf)
        return struct.unpack_from("=H", buf, 2)[0] & 0x30 == 0x30

    def read(self, project):
        data = ctypes.create_string_buffer(72)
        try:
            self.quota(0x800007, project, data)
        except OSError as e:
            if e.errno != errno.ENOENT:
                raise
        hard, soft, used, ino_hard, ino_soft, inodes = struct.unpack_from("=6Q", data)
        return hard * 1024, used, inodes, bool(soft or ino_hard or ino_soft)

    def limit(self, project, size):
        require(size % 1024 == 0 and 0 <= size <= 2**50, "quota requires whole KiB")
        data = ctypes.create_string_buffer(72)
        struct.pack_into("=Q", data, 0, size // 1024)
        struct.pack_into("=I", data, 64, 1)
        self.quota(0x800008, project, data)
        require(self.read(project)[0] == size, "kernel did not apply hard limit")


def attributes(path, project=None):
    with contextlib.ExitStack() as stack:
        fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, fd)
        data = bytearray(28)
        fcntl.ioctl(fd, 0x801c581f, data, True)
        flags, _, _, ident = struct.unpack_from("=4I", data)
        if project is not None:
            struct.pack_into("=I", data, 0, flags | 0x200)
            struct.pack_into("=I", data, 12, project)
            fcntl.ioctl(fd, 0x401c5820, data)
            return attributes(path)
        return ident, bool(flags & 0x200)


def state_write(path, data):
    # The caller holds the exclusive directory lock. Recover an interrupted
    # replace without accumulating temporary records.
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="ascii") as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    fd = os.open(os.path.dirname(path), os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def result(pool, project):
    hard, used, _, _ = pool.read(project)
    return {"usedBytes": str(used), "limitBytes": str(hard) if hard else None}


def new_id(pool):
    # This high range is reserved to Pinory on the pool. Inode usage also
    # detects empty directories belonging to an existing external project.
    for _ in range(32):
        ident = 0x40000000 + secrets.randbelow(0x3fffffff)
        if not any(pool.read(ident)):
            return ident
    raise Unsafe("no free project ID")


def assert_no_mounts_under(path):
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as f:
        for line in f:
            dest = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4])
            require(dest != path and not dest.startswith(path + "/"), "nested mount still active")


def probe(root, pool_id):
    staging = os.path.join(root, ".quota-probe")
    os.makedirs(staging, mode=0o700, exist_ok=True)
    trusted(staging)
    req = {"root": staging, "pool": pool_id, "key": pool_id}
    record = os.path.join(staging, ".project-identities", pool_id)

    def cleanup():
        if os.path.exists(record):
            with open(record, encoding="ascii") as f:
                row = json.load(f)
            main(dict(req, op="retire", receipt={k: row[k] for k in ("pool", "id", "uuid")}))
            os.unlink(record)

    def write(name, data):
        with open(os.path.join(staging, pool_id, name), "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())

    cleanup()
    try:
        main(dict(req, op="prepare", bytes=1024**2))
        write("workspace/probe", bytes(32*1024))
        content = b"x" * (2*1024**2)
        try:
            write("private.bot-files/excess", content)
        except OSError as e:
            if e.errno not in (errno.ENOSPC, errno.EDQUOT):
                raise
            main(dict(req, op="resize", bytes=8*1024**2))
            write("private.bot-files/excess", content)
            return
        raise Unsafe("quota not enforced on host writes")
    finally:
        cleanup()
        os.rmdir(os.path.dirname(record))
        os.rmdir(staging)


def main(req):
    op, root = req["op"], req["root"]
    os.umask(0o077)
    info = mount(root)
    require(info["uuid"] == req["pool"], "pool identity changed")
    pool = Pool(root)
    try:
        return operate(req, root, info, pool)
    finally:
        os.close(pool.fd)


def operate(req, root, info, pool):
    op = req["op"]
    if op == "inspect":
        try:
            return pool.enforced()
        except OSError as e:
            if e.errno in (errno.ENOSYS, errno.EOPNOTSUPP, errno.ESRCH, errno.EINVAL):
                return False
            raise
    require(pool.enforced(), "project quota is not enforced")
    # Serialize allocation and retirement across host processes. Reads never
    # enumerate other projects. Child data is not accessible through this helper.
    fcntl.flock(pool.fd, fcntl.LOCK_SH if op in ("usage", "identity") else fcntl.LOCK_EX)
    if op == "probe":
        return probe(root, info["uuid"])
    if op in ("prepare", "resize") and req.get("bytes") is not None:
        size = req["bytes"]
        require(type(size) is int and 0 < size <= 2**50 and size % 1024 == 0, "quota requires whole KiB")
    key = str(uuid.UUID(req["key"]))
    require(key == req["key"], "invalid project key")
    path = os.path.join(root, key)
    index = os.path.join(root, ".project-identities")
    if op == "prepare":
        os.makedirs(index, mode=0o700, exist_ok=True)
    trusted(index)
    record = os.path.join(index, key)
    try:
        with open(record, encoding="ascii") as f:
            row = json.load(f)
    except FileNotFoundError:
        require(op == "prepare" and not os.path.lexists(path), "unknown project identity")
        row = {"pool": info["uuid"], "id": str(new_id(pool)), "uuid": str(uuid.uuid4()), "phase": "creating"}
        state_write(record, row)
    require(row["pool"] == info["uuid"], "wrong project pool")
    ident = int(row["id"])
    receipt = {k: row[k] for k in ("pool", "id", "uuid")}
    if op == "retire":
        require(req["receipt"] == receipt, "retirement identity mismatch")
        if row["phase"] == "retired":
            return None
        if row["phase"] == "creating":
            if os.path.lexists(path):
                trusted(path)
                require(attributes(path)[0] in (0, ident), "unexpected staging owner")
                os.rmdir(path)  # A creating project may never contain user data.
            row["phase"] = "retired"
            state_write(record, row)
            return None
    if op == "prepare" and row["phase"] == "creating":
        # This directory is never published until tagged and recorded.
        os.makedirs(path, mode=0o700, exist_ok=True)
        s = trusted(path)
        require(not os.listdir(path) and attributes(path)[0] in (0, ident), "unexpected staging contents")
        require(attributes(path, ident) == (ident, True), "project inheritance failed")
        row.update(phase="active", inode=s.st_ino)
        state_write(record, row)
    require(row["phase"] == "active" or op == "retire" and row["phase"] == "retiring", "project inactive")
    if os.path.lexists(path):
        s = trusted(path)
        require(s.st_dev == os.fstat(pool.fd).st_dev and s.st_ino == row["inode"]
                and attributes(path) == (ident, True), "original project directory changed")
    else:
        require(op == "retire" and row["phase"] == "retiring", "original project missing")
    if op == "identity":
        return receipt
    if op == "retire":
        assert_no_mounts_under(path)
        row["phase"] = "retiring"
        state_write(record, row)
        if os.path.lexists(path):
            require(shutil.rmtree.avoids_symlink_attacks, "safe removal unavailable")
            shutil.rmtree(path)
        _, used, inodes, _ = pool.read(ident)
        if used or inodes:
            # XFS can defer inactivation of unlinked inodes. Sync only on
            # retirement; do not release space still held by open files.
            if pool.libc.syncfs(pool.fd) != 0:
                raise OSError(ctypes.get_errno(), "syncfs")
            for delay in (0.02, 0.05, 0.1, 0.25):
                _, used, inodes, _ = pool.read(ident)
                if not used and not inodes:
                    break
                time.sleep(delay)
        require(not used and not inodes, "project still owns files")
        pool.limit(ident, 0)
        row["phase"] = "retired"
        state_write(record, row)
        return None
    if op in ("prepare", "resize") and req.get("bytes") is not None:
        size = req["bytes"]
        old, used, _, _ = pool.read(ident)
        if size != old:
            growth = size - (old or used)
            space = os.fstatvfs(pool.fd)
            require(growth <= 0 or space.f_bavail * space.f_frsize >= growth + 256 * 1024**2,
                    "insufficient free space")
            pool.limit(ident, size)
    if op == "prepare":
        for child, mode in (("workspace", 0o755), ("private.bot-files", 0o700)):
            dest = os.path.join(path, child)
            try:
                os.mkdir(dest, mode)
                os.chmod(dest, mode)
            except FileExistsError:
                pass
            s = os.lstat(dest)
            require(stat.S_ISDIR(s.st_mode) and s.st_dev == os.fstat(pool.fd).st_dev
                    and attributes(dest) == (ident, True), "invalid project child")
            if child != "workspace":
                require(s.st_uid == os.geteuid() and not s.st_mode & 0o077, "invalid private directory")
    require(op in ("prepare", "resize", "usage"), "unknown operation")
    return result(pool, ident)


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-runtime"]:
        require(os.access("/usr/bin/findmnt", os.X_OK), "findmnt missing")
    else:
        print(json.dumps(main(json.load(sys.stdin))))
