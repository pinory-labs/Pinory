package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	w "golang.org/x/sys/windows"
)

type transferPipeWriter w.Handle

func (pipe transferPipeWriter) Write(bytes []byte) (int, error) {
	offset, delay := 0, time.Millisecond
	var since time.Time
	for offset < len(bytes) {
		var written uint32
		err := w.WriteFile(w.Handle(pipe), bytes[offset:], &written, nil)
		offset += int(written)
		if err != nil {
			return offset, err
		}
		if written != 0 {
			since, delay = time.Time{}, time.Millisecond
			continue
		}
		// Windows can report success without accepting bytes on inherited pipes.
		// Wait only when the pipe is full, and never resend bytes it accepted.
		if since.IsZero() {
			since = time.Now()
		} else if time.Since(since) >= 90*time.Second {
			return offset, io.ErrNoProgress
		}
		time.Sleep(delay)
		if delay < 16*time.Millisecond {
			delay *= 2
		}
	}
	return offset, nil
}

func transferOutput(file *os.File) (io.Writer, error) {
	// The child end of the libuv pipe must wait for the reader under backpressure.
	handle := w.Handle(file.Fd())
	kind, err := w.GetFileType(handle)
	if err != nil || kind != w.FILE_TYPE_PIPE {
		return file, err
	}
	mode := uint32(w.PIPE_READMODE_BYTE | w.PIPE_WAIT)
	if err := w.SetNamedPipeHandleState(handle, &mode, nil, nil); err != nil {
		return nil, err
	}
	return transferPipeWriter(handle), nil
}

type directory struct {
	path string
	dirs []w.Handle
	disk uint32
}

const directoryAccess = w.FILE_TRAVERSE | w.FILE_READ_ATTRIBUTES | w.SYNCHRONIZE
const shareDirectory = w.FILE_SHARE_READ | w.FILE_SHARE_WRITE
const shareFile = shareDirectory | w.FILE_SHARE_DELETE

func openDirectory(path string) (*directory, error) {
	volume := filepath.VolumeName(path)
	if !filepath.IsAbs(path) || len(volume) != 2 || volume[1] != ':' {
		return nil, unsupported
	}
	root := volume + `\`
	rootName, err := w.UTF16PtrFromString(root)
	if err != nil || w.GetDriveType(rootName) != w.DRIVE_FIXED {
		return nil, unsupported
	}
	h, err := w.CreateFile(rootName, directoryAccess, shareDirectory, nil, w.OPEN_EXISTING,
		w.FILE_FLAG_BACKUP_SEMANTICS|w.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	d := &directory{path: root, dirs: []w.Handle{h}}
	var resolved [512]uint16
	const volumeNameGUID = 1
	n, err := w.GetFinalPathNameByHandle(h, &resolved[0], uint32(len(resolved)), volumeNameGUID)
	final := w.UTF16ToString(resolved[:])
	if err != nil || n >= uint32(len(resolved)) || !strings.HasPrefix(final, `\\?\Volume{`) || !strings.HasSuffix(final, `}\`) {
		d.close()
		return nil, unsupported
	}
	var fs [32]uint16
	err = w.GetVolumeInformationByHandle(h, nil, 0, &d.disk, nil, nil, &fs[0], uint32(len(fs)))
	if err != nil || w.UTF16ToString(fs[:]) != "NTFS" {
		d.close()
		return nil, unsupported
	}
	for _, part := range strings.Split(strings.TrimPrefix(path, root), `\`) {
		if part == "" {
			continue
		}
		if err := d.descend(part, w.FILE_OPEN, nil, directoryAccess); err != nil {
			d.close()
			return nil, err
		}
	}
	return d, nil
}

func (d *directory) fd() w.Handle { return d.dirs[len(d.dirs)-1] }
func (d *directory) close() {
	for i := len(d.dirs) - 1; i >= 0; i-- {
		w.CloseHandle(d.dirs[i])
	}
}

func (d *directory) descend(part string, disposition uint32, acl *w.SECURITY_DESCRIPTOR, access uint32) error {
	h, err := openAt(d.fd(), part, access, shareDirectory, disposition, w.FILE_DIRECTORY_FILE, acl)
	if err != nil {
		return err
	}
	d.dirs = append(d.dirs, h)
	d.path = filepath.Join(d.path, part)
	return nil
}

func openAt(dir w.Handle, name string, access, share, disposition, options uint32, acl *w.SECURITY_DESCRIPTOR) (w.Handle, error) {
	if !validComponent(name) || strings.TrimRight(name, " .") != name {
		return 0, unsupported
	}
	ntname, err := w.NewNTUnicodeString(name)
	if err != nil {
		return 0, unsupported
	}
	attrs := w.OBJECT_ATTRIBUTES{RootDirectory: dir, ObjectName: ntname, Attributes: w.OBJ_CASE_INSENSITIVE, SecurityDescriptor: acl}
	attrs.Length = uint32(unsafe.Sizeof(attrs))
	var h w.Handle
	var io w.IO_STATUS_BLOCK
	if err := w.NtCreateFile(&h, access|w.SYNCHRONIZE, &attrs, &io, nil, 0, share, disposition,
		options|w.FILE_OPEN_REPARSE_POINT|w.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0); err != nil {
		return 0, err
	}
	var info w.ByHandleFileInformation
	if err := w.GetFileInformationByHandle(h, &info); err != nil || info.FileAttributes&w.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		w.CloseHandle(h)
		return 0, conflict
	}
	return h, nil
}

func (d *directory) current() error {
	// Every component is held without delete sharing for the operation.
	return nil
}

func (d *directory) sameVolume(other *directory) bool { return d.disk == other.disk }

func (d *directory) requireAbsent(name string) error {
	h, err := openAt(d.fd(), name, w.FILE_READ_ATTRIBUTES, shareFile, w.FILE_OPEN, 0, nil)
	if err == nil {
		w.CloseHandle(h)
		return conflict
	}
	if errorCode(err) == "missing" {
		return nil
	}
	return err
}

func (d *directory) open(name string) (*os.File, error) {
	h, err := openAt(d.fd(), name, w.GENERIC_READ, shareFile, w.FILE_OPEN, w.FILE_NON_DIRECTORY_FILE, nil)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), name), nil
}

func (d *directory) openReplacement(name string, lock bool) (*os.File, error) {
	share := uint32(shareFile)
	if lock {
		share &^= w.FILE_SHARE_WRITE
	}
	h, err := openAt(d.fd(), name, w.GENERIC_READ|w.FILE_WRITE_DATA|w.DELETE, share, w.FILE_OPEN, w.FILE_NON_DIRECTORY_FILE, nil)
	if err != nil {
		return nil, err
	}
	var info w.ByHandleFileInformation
	// Do not discard NTFS metadata such as a Zone.Identifier stream on replacement.
	var stream struct {
		next, length     uint32
		size, allocation int64
		name             [32]uint16
	}
	if err := w.GetFileInformationByHandle(h, &info); err != nil ||
		info.FileAttributes & ^uint32(w.FILE_ATTRIBUTE_NORMAL|w.FILE_ATTRIBUTE_ARCHIVE) != 0 {
		w.CloseHandle(h)
		return nil, fmt.Errorf("%w: original has unsupported Windows attributes (%x, %v)", unsupported, info.FileAttributes, err)
	}
	if err := w.GetFileInformationByHandleEx(h, w.FileStreamInfo, (*byte)(unsafe.Pointer(&stream)), uint32(unsafe.Sizeof(stream))); err != nil ||
		stream.next != 0 || stream.length != 14 || w.UTF16ToString(stream.name[:7]) != "::$DATA" {
		w.CloseHandle(h)
		return nil, fmt.Errorf("%w: original has unsupported NTFS streams (%d, %d, %v)", unsupported, stream.next, stream.length, err)
	}
	return os.NewFile(uintptr(h), name), nil
}

const fileAccessSecurity = w.OWNER_SECURITY_INFORMATION | w.GROUP_SECURITY_INFORMATION | w.DACL_SECURITY_INFORMATION

func preserveAccess(original, staged *os.File) error {
	from, to := w.Handle(original.Fd()), w.Handle(staged.Fd())
	security, err := w.GetSecurityInfo(from, w.SE_FILE_OBJECT, fileAccessSecurity)
	if err != nil {
		return err
	}
	label, err := w.GetSecurityInfo(from, w.SE_FILE_OBJECT, w.LABEL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("%w: cannot query original integrity label: %v", unsupported, err)
	}
	if acl, _, err := label.SACL(); acl != nil && acl.AceCount != 0 || err != nil && !errors.Is(err, w.ERROR_OBJECT_NOT_FOUND) {
		return fmt.Errorf("%w: original has an explicit integrity label", unsupported)
	}
	control, _, err := security.Control()
	if err != nil {
		return err
	}
	flags := w.SECURITY_INFORMATION(fileAccessSecurity | w.UNPROTECTED_DACL_SECURITY_INFORMATION)
	if control&w.SE_DACL_PROTECTED != 0 {
		flags = fileAccessSecurity | w.PROTECTED_DACL_SECURITY_INFORMATION
	}
	if err := w.SetKernelObjectSecurity(to, flags, security); err != nil {
		return err
	}
	copied, err := w.GetSecurityInfo(to, w.SE_FILE_OBJECT, fileAccessSecurity)
	if err != nil || !sameFileAccess(security, copied) {
		return fmt.Errorf("%w: could not preserve the original Windows security descriptor", unsupported)
	}
	return nil
}

func sameFileAccess(a, b *w.SECURITY_DESCRIPTOR) bool {
	ownerA, _, oa := a.Owner()
	ownerB, _, ob := b.Owner()
	groupA, _, ga := a.Group()
	groupB, _, gb := b.Group()
	controlA, _, ca := a.Control()
	controlB, _, cb := b.Control()
	if oa != nil || ob != nil || ga != nil || gb != nil || ca != nil || cb != nil ||
		ownerA == nil || ownerB == nil || groupA == nil || groupB == nil ||
		!ownerA.Equals(ownerB) || !groupA.Equals(groupB) ||
		(controlA^controlB)&(w.SE_DACL_PRESENT|w.SE_DACL_PROTECTED) != 0 {
		return false
	}
	aclA, _, errA := a.DACL()
	aclB, _, errB := b.DACL()
	if errA != nil || errB != nil || aclA == nil || aclB == nil || aclA.AceCount != aclB.AceCount {
		return false
	}
	// NTFS can normalize the auto-inherited marker when setting an ACL.
	// Compare its protection bit and the actual ordered ACEs.
	for index := uint32(0); index < uint32(aclA.AceCount); index++ {
		var aceA, aceB *w.ACCESS_ALLOWED_ACE
		if w.GetAce(aclA, index, &aceA) != nil || w.GetAce(aclB, index, &aceB) != nil ||
			aceA.Header.AceSize != aceB.Header.AceSize ||
			!bytes.Equal(unsafe.Slice((*byte)(unsafe.Pointer(aceA)), aceA.Header.AceSize), unsafe.Slice((*byte)(unsafe.Pointer(aceB)), aceB.Header.AceSize)) {
			return false
		}
	}
	return true
}

func privateStage(root string, parts []string) (*directory, error) {
	d, err := openDirectory(root)
	if err != nil {
		return nil, err
	}
	token, err := w.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		d.close()
		return nil, err
	}
	user := token.User.Sid.String()
	acl, err := w.SecurityDescriptorFromString("O:" + user + "D:P(A;;FA;;;SY)(A;;FA;;;" + user + ")")
	if err != nil {
		d.close()
		return nil, err
	}
	for i, part := range parts {
		dirAccess, security := uint32(directoryAccess), (*w.SECURITY_DESCRIPTOR)(nil)
		if i == len(parts)-1 {
			dirAccess |= w.READ_CONTROL | w.FILE_LIST_DIRECTORY
			security = acl
		}
		if err := d.descend(part, w.FILE_OPEN_IF, security, dirAccess); err != nil {
			d.close()
			return nil, err
		}
	}
	actual, err := w.GetSecurityInfo(d.fd(), w.SE_FILE_OBJECT, w.OWNER_SECURITY_INFORMATION|w.DACL_SECURITY_INFORMATION)
	if err != nil || actual.String() != acl.String() {
		d.close()
		return nil, unsupported
	}
	return d, nil
}

func (d *directory) create(name string) (*os.File, error) {
	token, err := w.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	user := token.User.Sid.String()
	acl, err := w.SecurityDescriptorFromString("O:" + user + "D:P(A;;FA;;;SY)(A;;FA;;;" + user + ")")
	if err != nil {
		return nil, err
	}
	h, err := openAt(d.fd(), name, w.GENERIC_WRITE|w.READ_CONTROL|w.WRITE_DAC|w.WRITE_OWNER|w.FILE_READ_ATTRIBUTES|w.DELETE, 0, w.FILE_CREATE, w.FILE_NON_DIRECTORY_FILE, acl)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), name), nil
}

func (d *directory) state(file *os.File) (fileState, error) {
	var info w.ByHandleFileInformation
	h := w.Handle(file.Fd())
	if err := w.GetFileInformationByHandle(h, &info); err != nil {
		return fileState{}, err
	}
	if info.NumberOfLinks != 1 || info.VolumeSerialNumber != d.disk ||
		info.FileAttributes&(w.FILE_ATTRIBUTE_DIRECTORY|w.FILE_ATTRIBUTE_REPARSE_POINT) != 0 ||
		info.FileSizeHigh >= 1<<21 {
		return fileState{}, unsupported
	}
	var basic struct {
		creation, access, write, change int64
		attributes, padding             uint32
	}
	if err := w.GetFileInformationByHandleEx(h, w.FileBasicInfo, (*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic))); err != nil {
		return fileState{}, err
	}
	return fileState{uint64(info.VolumeSerialNumber), uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow),
		int64(info.FileSizeHigh)<<32 | int64(info.FileSizeLow), basic.write, basic.change}, nil
}

func (d *directory) publish(_ string, file *os.File, target *directory, name string, replace bool) error {
	ntname, err := w.UTF16FromString(name)
	if err != nil || !validComponent(name) || strings.TrimRight(name, " .") != name {
		return unsupported
	}
	type renameInformation struct {
		replace uint32
		root    w.Handle
		length  uint32
		name    [1]uint16
	}
	var header renameInformation
	nameBytes := len(ntname) * 2
	data := make([]byte, int(unsafe.Offsetof(header.name))+nameBytes+int(unsafe.Sizeof(header)))
	request := (*renameInformation)(unsafe.Pointer(&data[0]))
	request.root, request.length = target.fd(), uint32(nameBytes-2)
	copy(unsafe.Slice(&request.name[0], len(ntname)), ntname)
	class := uint32(w.FileRenameInformation)
	if replace {
		// FileRenameInformationEx permits replacing a name while retaining our
		// handle to the old file. Other writers still cannot modify that handle.
		const fileRenameInformationEx = 65
		class = fileRenameInformationEx
		request.replace = w.FILE_RENAME_REPLACE_IF_EXISTS | w.FILE_RENAME_POSIX_SEMANTICS
	}
	var io w.IO_STATUS_BLOCK
	return w.NtSetInformationFile(w.Handle(file.Fd()), &io, &data[0],
		uint32(int(unsafe.Offsetof(header.name))+nameBytes), class)
}

func (d *directory) remove(_ string, file *os.File) {
	remove := byte(1)
	_ = w.SetFileInformationByHandle(w.Handle(file.Fd()), w.FileDispositionInfo, &remove, 1)
}

func (d *directory) listStageNames(limit int) ([]string, error) {
	var copy w.Handle
	proc := w.CurrentProcess()
	if err := w.DuplicateHandle(proc, d.fd(), proc, &copy, 0, false, w.DUPLICATE_SAME_ACCESS); err != nil {
		return nil, err
	}
	dir := os.NewFile(uintptr(copy), d.path)
	defer dir.Close()
	return dir.Readdirnames(limit)
}

func (d *directory) openStageForCleanup(name string) (*os.File, error) {
	h, err := openAt(d.fd(), name, w.DELETE|w.FILE_READ_ATTRIBUTES, 0, w.FILE_OPEN, w.FILE_NON_DIRECTORY_FILE, nil)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), name), nil
}

func (d *directory) publishedState(_ string, file *os.File) (fileState, error) {
	// The published file still has its exclusive Windows handle until cleanup.
	return d.state(file)
}

func platformError(err error) string {
	var status w.NTStatus
	if errors.As(err, &status) {
		err = status.Errno()
	}
	switch {
	case errors.Is(err, w.ERROR_FILE_NOT_FOUND), errors.Is(err, w.ERROR_PATH_NOT_FOUND):
		return "missing"
	case errors.Is(err, w.ERROR_FILE_EXISTS), errors.Is(err, w.ERROR_ALREADY_EXISTS),
		errors.Is(err, w.ERROR_SHARING_VIOLATION):
		return "conflict"
	case errors.Is(err, w.ERROR_DISK_FULL), errors.Is(err, w.ERROR_HANDLE_DISK_FULL):
		return "full"
	case errors.Is(err, w.ERROR_ACCESS_DENIED):
		return "denied"
	case errors.Is(err, w.ERROR_NOT_SAME_DEVICE), errors.Is(err, w.ERROR_NOT_SUPPORTED):
		return "unsupported"
	default:
		return "failed"
	}
}
