package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/ebitengine/purego"
	u "golang.org/x/sys/unix"
)

func transferOutput(file *os.File) (io.Writer, error) { return file, nil }

type directory struct {
	path string
	fd   int
	stat u.Stat_t
}

const dirFlags = u.O_RDONLY | u.O_DIRECTORY | u.O_NOFOLLOW | u.O_CLOEXEC
const fileFlags = u.O_NOFOLLOW | u.O_NONBLOCK | u.O_CLOEXEC

func openDirectory(path string) (*directory, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, unsupported
	}
	fd, err := u.Open("/", dirFlags, 0)
	if err != nil {
		return nil, err
	}
	d := &directory{path: "/", fd: fd}
	for _, part := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		if part != "" {
			if err := d.descend(part, false); err != nil {
				d.close()
				return nil, err
			}
		}
	}
	var fs u.Statfs_t
	if err := u.Fstatfs(d.fd, &fs); err != nil || fs.Flags&u.MNT_LOCAL == 0 || u.ByteSliceToString(fs.Fstypename[:]) != "apfs" {
		d.close()
		return nil, unsupported
	}
	if err := u.Fstat(d.fd, &d.stat); err != nil {
		d.close()
		return nil, err
	}
	return d, nil
}

func (d *directory) descend(part string, create bool) error {
	if !validComponent(part) {
		return unsupported
	}
	if create {
		if err := u.Mkdirat(d.fd, part, 0700); err != nil && !errors.Is(err, u.EEXIST) {
			return err
		}
	}
	fd, err := u.Openat(d.fd, part, dirFlags, 0)
	if err != nil {
		return err
	}
	u.Close(d.fd)
	d.fd, d.path = fd, filepath.Join(d.path, part)
	return nil
}

func (d *directory) close() { u.Close(d.fd) }

func (d *directory) current() error {
	current, err := openDirectory(d.path)
	if err != nil {
		return conflict
	}
	defer current.close()
	if current.stat.Ino != d.stat.Ino || current.stat.Dev != d.stat.Dev {
		return conflict
	}
	return nil
}

func (d *directory) sameVolume(other *directory) bool { return d.stat.Dev == other.stat.Dev }

func (d *directory) requireAbsent(name string) error {
	var info u.Stat_t
	err := u.Fstatat(d.fd, name, &info, u.AT_SYMLINK_NOFOLLOW)
	if err == nil {
		return conflict
	}
	if errors.Is(err, u.ENOENT) {
		return nil
	}
	return err
}

func (d *directory) open(name string) (*os.File, error) {
	fd, err := u.Openat(d.fd, name, u.O_RDONLY|fileFlags, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(fd), name), nil
}

func (d *directory) openReplacement(name string, _ bool) (*os.File, error) {
	fd, err := u.Openat(d.fd, name, u.O_RDWR|fileFlags, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), name)
	if _, err := replacementMode(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func replacementMode(f *os.File) (u.Stat_t, error) {
	var info u.Stat_t
	fd := int(f.Fd())
	if err := u.Fstat(fd, &info); err != nil {
		return info, err
	}
	if info.Uid != uint32(u.Geteuid()) || info.Mode&u.S_IFMT != u.S_IFREG || info.Mode&07000 != 0 ||
		info.Mode&0200 == 0 || info.Flags != 0 || !noExtendedACL(fd) {
		return info, unsupported
	}
	if size, err := u.Flistxattr(fd, nil); err != nil || size != 0 {
		return info, unsupported
	}
	return info, nil
}

func preserveAccess(original, staged *os.File) error {
	info, err := replacementMode(original)
	if err != nil {
		return err
	}
	fd := int(staged.Fd())
	var current u.Stat_t
	if err := u.Fstat(fd, &current); err != nil {
		return err
	}
	if current.Gid != info.Gid {
		if err := u.Fchown(fd, -1, int(info.Gid)); err != nil {
			return err
		}
	}
	return u.Fchmod(fd, uint32(info.Mode&0777))
}

func privateStage(root string, parts []string) (*directory, error) {
	d, err := openDirectory(root)
	if err != nil {
		return nil, err
	}
	for _, part := range parts {
		if err := d.descend(part, true); err != nil {
			d.close()
			return nil, err
		}
	}
	if err := u.Fstat(d.fd, &d.stat); err != nil || !ownerPrivate(d.fd, d.stat) {
		d.close()
		return nil, unsupported
	}
	return d, nil
}

func ownerPrivate(fd int, info u.Stat_t) bool {
	return info.Uid == uint32(u.Geteuid()) && info.Mode&0077 == 0 && noExtendedACL(fd)
}

func noExtendedACL(fd int) bool {
	// POSIX mode bits alone do not exclude APFS extended ACLs.
	lib, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_LAZY|purego.RTLD_LOCAL)
	if err != nil {
		return false
	}
	defer purego.Dlclose(lib)
	var getACL func(int32) uintptr
	var errno func() *int32
	var freeACL func(uintptr) int32
	purego.RegisterLibFunc(&getACL, lib, "acl_get_fd")
	purego.RegisterLibFunc(&errno, lib, "__error")
	purego.RegisterLibFunc(&freeACL, lib, "acl_free")
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	lastError := errno()
	*lastError = 0
	acl := getACL(int32(fd))
	if acl != 0 {
		freeACL(acl)
		return false
	}
	return *lastError == int32(u.ENOENT)
}

func (d *directory) create(name string) (*os.File, error) {
	fd, err := u.Openat(d.fd, name, u.O_RDWR|u.O_CREAT|u.O_EXCL|fileFlags, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), name)
	var info u.Stat_t
	if err := u.Fstat(fd, &info); err != nil || !ownerPrivate(fd, info) {
		d.remove(name, f)
		f.Close()
		return nil, unsupported
	}
	return f, nil
}

func (d *directory) state(f *os.File) (fileState, error) {
	var info u.Stat_t
	if err := u.Fstat(int(f.Fd()), &info); err != nil {
		return fileState{}, err
	}
	if info.Mode&u.S_IFMT != u.S_IFREG || info.Nlink != 1 || info.Dev != d.stat.Dev || info.Size < 0 || info.Size >= 1<<53 {
		return fileState{}, unsupported
	}
	return fileState{uint64(info.Dev), info.Ino, info.Size, info.Mtim.Nano(), info.Ctim.Nano()}, nil
}

func (d *directory) publish(temp string, file *os.File, target *directory, name string, replace bool) error {
	var entry, stage u.Stat_t
	if u.Fstatat(d.fd, temp, &entry, u.AT_SYMLINK_NOFOLLOW) != nil ||
		u.Fstat(int(file.Fd()), &stage) != nil || entry.Dev != stage.Dev || entry.Ino != stage.Ino {
		return conflict
	}
	if replace {
		return u.Renameat(d.fd, temp, target.fd, name)
	}
	return u.RenameatxNp(d.fd, temp, target.fd, name, u.RENAME_EXCL)
}

func (d *directory) remove(name string, file *os.File) {
	var entry, stage u.Stat_t
	if u.Fstatat(d.fd, name, &entry, u.AT_SYMLINK_NOFOLLOW) == nil &&
		u.Fstat(int(file.Fd()), &stage) == nil && entry.Ino == stage.Ino && entry.Dev == stage.Dev {
		_ = u.Unlinkat(d.fd, name, 0)
	}
}

func (d *directory) listStageNames(limit int) ([]string, error) {
	fd, err := u.Openat(d.fd, ".", dirFlags, 0)
	if err != nil {
		return nil, err
	}
	dir := os.NewFile(uintptr(fd), d.path)
	defer dir.Close()
	return dir.Readdirnames(limit)
}

func (d *directory) openStageForCleanup(name string) (*os.File, error) { return d.open(name) }

func (d *directory) publishedState(name string, file *os.File) (fileState, error) {
	state, err := d.state(file)
	if err != nil {
		return fileState{}, err
	}
	var info u.Stat_t
	if d.current() != nil || u.Fstatat(d.fd, name, &info, u.AT_SYMLINK_NOFOLLOW) != nil ||
		info.Ino != state.inode || uint64(info.Dev) != state.device {
		return fileState{}, uncertain
	}
	return state, nil
}

func platformError(err error) string {
	switch {
	case errors.Is(err, u.ELOOP), errors.Is(err, u.ENOTDIR):
		return "conflict"
	case errors.Is(err, u.EXDEV), errors.Is(err, u.ENOTSUP):
		return "unsupported"
	case errors.Is(err, u.ENOSPC), errors.Is(err, u.EDQUOT):
		return "full"
	default:
		return "failed"
	}
}
