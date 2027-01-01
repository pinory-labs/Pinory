package main

import (
	"os"
	"path/filepath"
	"testing"

	w "golang.org/x/sys/windows"
)

func TestReplacementKeepsWindowsSecurity(t *testing.T) {
	t.Run("inherited permissions", func(t *testing.T) { testReplacement(t, false) })
	t.Run("protected permissions from Save As", func(t *testing.T) { testReplacement(t, true) })
}

func testReplacement(t *testing.T, private bool) {
	root := t.TempDir()
	path := filepath.Join(root, "document.txt")
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	if private {
		token, err := w.GetCurrentProcessToken().GetTokenUser()
		if err != nil {
			t.Fatal(err)
		}
		user := token.User.Sid.String()
		sd, err := w.SecurityDescriptorFromString("D:P(A;;FA;;;SY)(A;;FA;;;" + user + ")")
		if err != nil {
			t.Fatal(err)
		}
		acl, _, err := sd.DACL()
		if err != nil {
			t.Fatal(err)
		}
		if err := w.SetNamedSecurityInfo(path, w.SE_FILE_OBJECT, w.DACL_SECURITY_INFORMATION|w.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
			t.Fatal(err)
		}
	}
	dir, err := openDirectory(root)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.close()
	original, err := dir.openReplacement("document.txt", false)
	if err != nil {
		t.Fatal(err)
	}
	before, err := w.GetSecurityInfo(w.Handle(original.Fd()), w.SE_FILE_OBJECT, fileAccessSecurity)
	if err != nil {
		t.Fatal(err)
	}
	version, err := dir.state(original)
	original.Close()
	if err != nil {
		t.Fatal(err)
	}
	const temp = "stage-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	var s session
	defer s.close()
	if _, err := s.begin(command{Op: "openWrite", Path: path, Root: root, Parts: []string{"private"}, Stage: temp, Expected: version.version()}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.file.WriteString("replacement"); err != nil {
		t.Fatal(err)
	}
	if err := s.file.Sync(); err != nil {
		t.Fatal(err)
	}
	seal, err := s.stage.state(s.file)
	if err != nil {
		t.Fatal(err)
	}
	s.sealed = &seal
	if _, err := s.commit(); err != nil {
		t.Fatal(err)
	}
	after, err := w.GetSecurityInfo(w.Handle(s.file.Fd()), w.SE_FILE_OBJECT, fileAccessSecurity)
	if err != nil || !sameFileAccess(before, after) {
		t.Fatalf("file access changed: %s -> %v (%v)", before.String(), after, err)
	}
}
