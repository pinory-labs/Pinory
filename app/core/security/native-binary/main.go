//go:build windows || darwin

package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const blockSize = 128 * 1024

var (
	unsupported = errors.New("unsupported")
	conflict    = errors.New("conflict")
	uncertain   = errors.New("uncertain")
	stageName   = regexp.MustCompile(`^stage-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
)

type command struct {
	Op, Path, Root, Stage, Expected string
	Parts                           []string
	Offset                          int64
	Length                          int
}
type reply struct {
	Error   string `json:"error,omitempty"`
	Exists  bool   `json:"exists,omitempty"`
	Version string `json:"version,omitempty"`
	Size    int64  `json:"size"`
	Length  int    `json:"length,omitempty"`
}
type fileState struct {
	device, inode uint64
	size          int64
	mod, change   int64
}

func (s fileState) version() string {
	return fmt.Sprintf("bin1-%x", sha256.Sum256([]byte(fmt.Sprintf("%d:%d:%d:%d:%d", s.device, s.inode, s.size, s.mod, s.change))))
}

type session struct {
	parent, stage *directory
	file          *os.File
	name, temp    string
	original      fileState
	replace       bool
	sealed        *fileState
	published     bool
}

func (s *session) close() {
	if s.file != nil {
		if s.stage != nil && !s.published {
			s.stage.remove(s.temp, s.file)
		}
		s.file.Close()
	}
	if s.stage != nil {
		s.stage.close()
	}
	if s.parent != nil {
		s.parent.close()
	}
}

func validComponent(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\:\x00")
}

func (s *session) begin(c command) (reply, error) {
	if !filepath.IsAbs(c.Path) || !validComponent(filepath.Base(c.Path)) || filepath.Clean(c.Path) != c.Path {
		return reply{}, unsupported
	}
	dir, err := openDirectory(filepath.Dir(c.Path))
	if err != nil {
		return reply{}, err
	}
	s.parent, s.name = dir, filepath.Base(c.Path)
	if c.Op == "openRead" {
		s.file, err = dir.open(s.name)
		if err != nil {
			return reply{}, err
		}
		s.original, err = dir.state(s.file)
		if err != nil {
			return reply{}, err
		}
		return reply{Version: s.original.version(), Size: s.original.size}, nil
	}
	if c.Op == "inspect" || c.Expected != "" {
		original, err := dir.openReplacement(s.name, false)
		if err != nil {
			if errorCode(err) == "missing" {
				if c.Op == "inspect" {
					return reply{}, nil
				}
				return reply{}, conflict
			}
			return reply{}, err
		}
		defer original.Close()
		s.original, err = dir.state(original)
		if err != nil {
			return reply{}, err
		}
		if c.Op == "inspect" {
			return reply{Exists: true, Version: s.original.version()}, nil
		}
		if c.Expected != s.original.version() {
			return reply{}, conflict
		}
		s.replace = true
	} else if err = dir.requireAbsent(s.name); err != nil {
		return reply{}, err
	}
	if c.Op != "openWrite" || !stageName.MatchString(c.Stage) || len(c.Parts) == 0 || len(c.Parts) > 8 {
		return reply{}, unsupported
	}
	s.stage, err = privateStage(c.Root, c.Parts)
	if err != nil {
		return reply{}, err
	}
	if !dir.sameVolume(s.stage) {
		return reply{}, unsupported
	}
	recoverStages(s.stage)
	s.temp = c.Stage
	s.file, err = s.stage.create(s.temp)
	return reply{}, err
}

func (s *session) verify() error {
	if err := s.parent.current(); err != nil {
		return err
	}
	if s.stage != nil {
		return s.stage.current()
	}
	check, err := s.parent.open(s.name)
	if err != nil {
		return conflict
	}
	defer check.Close()
	fresh, err := s.parent.state(check)
	if err != nil || fresh != s.original {
		return conflict
	}
	current, err := s.parent.state(s.file)
	if err != nil || current != s.original {
		return conflict
	}
	return nil
}

func (s *session) commit() (reply, error) {
	if s.sealed == nil || s.published || s.stage == nil {
		return reply{}, unsupported
	}
	if err := s.verify(); err != nil {
		return reply{}, err
	}
	staged, err := s.stage.state(s.file)
	if err != nil || staged != *s.sealed {
		return reply{}, conflict
	}
	if s.replace {
		original, err := s.parent.openReplacement(s.name, true)
		if err != nil {
			if errorCode(err) == "missing" {
				return reply{}, conflict
			}
			return reply{}, err
		}
		defer original.Close()
		if current, err := s.parent.state(original); err != nil || current != s.original {
			return reply{}, conflict
		}
		if err := preserveAccess(original, s.file); err != nil {
			return reply{}, err
		}
		if err := s.file.Sync(); err != nil {
			return reply{}, err
		}
		if err := s.verify(); err != nil {
			return reply{}, err
		}
		check, err := s.parent.open(s.name)
		if err != nil {
			return reply{}, conflict
		}
		current, err := s.parent.state(check)
		check.Close()
		if err != nil || current != s.original {
			return reply{}, conflict
		}
	}
	if err = s.stage.publish(s.temp, s.file, s.parent, s.name, s.replace); err != nil {
		return reply{}, err
	}
	s.published = true
	now, err := s.parent.publishedState(s.name, s.file)
	if err != nil || now.inode != staged.inode || now.device != staged.device {
		return reply{}, uncertain
	}
	return reply{Version: now.version()}, nil
}

func recoverStages(d *directory) {
	entries, err := d.listStageNames(128)
	if err != nil && !errors.Is(err, io.EOF) {
		return
	}
	deadline := time.Now().Add(-24 * time.Hour)
	for _, name := range entries {
		if !stageName.MatchString(name) {
			continue
		}
		file, err := d.openStageForCleanup(name)
		if err != nil {
			continue
		}
		if info, err := file.Stat(); err == nil && info.Mode().IsRegular() && info.ModTime().Before(deadline) {
			if _, err := d.state(file); err == nil {
				d.remove(name, file)
			}
		}
		file.Close()
	}
}

func errorCode(err error) string {
	switch {
	case errors.Is(err, unsupported):
		return "unsupported"
	case errors.Is(err, conflict), errors.Is(err, os.ErrExist):
		return "conflict"
	case errors.Is(err, uncertain):
		return "uncertain"
	case errors.Is(err, os.ErrNotExist):
		return "missing"
	case errors.Is(err, os.ErrPermission):
		return "denied"
	default:
		return platformError(err)
	}
}

func run(in io.Reader, out io.Writer) {
	var s session
	defer s.close()
	input := bufio.NewReaderSize(in, 64*1024)
	output := bufio.NewWriterSize(out, blockSize)
	body := make([]byte, blockSize)
	for {
		line, err := input.ReadSlice('\n')
		if err != nil {
			if !errors.Is(err, io.EOF) {
				fmt.Fprintln(os.Stderr, "native transfer input:", err)
			}
			return
		}
		var c command
		if json.Unmarshal(line, &c) != nil || c.Length < 0 || c.Length > blockSize {
			fmt.Fprintln(os.Stderr, "native transfer invalid command")
			return
		}
		var r reply
		var payload []byte
		switch {
		case s.parent == nil:
			r, err = s.begin(c)
		case c.Op == "verify" && s.file != nil && s.stage == nil:
			err = s.verify()
		case c.Op == "read" && s.file != nil && s.stage == nil && c.Offset >= 0 && c.Offset <= s.original.size &&
			int64(c.Length) <= s.original.size-c.Offset:
			var n int
			n, err = s.file.ReadAt(body[:c.Length], c.Offset)
			if err == nil || err == io.EOF {
				err, r.Length, payload = nil, n, body[:n]
			}
		case c.Op == "write" && s.file != nil && s.stage != nil && s.sealed == nil:
			if _, err = io.ReadFull(input, body[:c.Length]); err != nil {
				return
			}
			r.Length, err = s.file.Write(body[:c.Length])
		case c.Op == "flush" && s.file != nil && s.stage != nil:
			if err = s.file.Sync(); err == nil {
				var now fileState
				now, err = s.stage.state(s.file)
				if err == nil {
					s.sealed = &now
				}
			}
		case c.Op == "commit":
			r, err = s.commit()
		default:
			err = unsupported
		}
		if err != nil {
			r, payload = reply{Error: errorCode(err)}, nil
		}
		if err := json.NewEncoder(output).Encode(r); err != nil {
			fmt.Fprintln(os.Stderr, "native transfer header:", err)
			return
		}
		if _, err := output.Write(payload); err != nil {
			fmt.Fprintln(os.Stderr, "native transfer output:", err)
			return
		}
		if err := output.Flush(); err != nil {
			fmt.Fprintln(os.Stderr, "native transfer flush:", err)
			return
		}
		if err != nil || c.Op == "inspect" || c.Op == "commit" {
			return
		}
	}
}

func main() {
	if len(os.Args) == 1 {
		output, err := transferOutput(os.Stdout)
		if err != nil {
			fmt.Fprintln(os.Stderr, "native transfer pipe:", err)
			os.Exit(1)
		}
		run(os.Stdin, output)
	}
}
