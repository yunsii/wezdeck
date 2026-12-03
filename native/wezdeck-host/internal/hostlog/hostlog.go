// Package hostlog writes wezdeck-host's `ts category=relay event=… key=value`
// rows (docs/logging-conventions.md) to stderr and relay.log. The running
// relay takes them over (SetRelay); a process without one — the Runtime
// bridge, `serve`, `local` — writes them to relay.log itself, so local writes
// and timings are on record next to remote ones.
//
// relay.log rotates at RotateBytes into relay.log.1 … .RotateBackups: it
// grew unbounded to 100 MB in 12 days (2026-12-03). Several processes append
// to it, so the renames happen under an flock on relay.log.lock, and a
// process that keeps the file open notices within a second that the path is
// a new file and reopens it (rows written meanwhile land in relay.log.1).
package hostlog

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// Path: where relay.log lives ("" = nowhere); main sets it.
var Path = func() string { return "" }

// ~26 days at 8.5 MB a day: diagnostics #49 reads a month of upgrade rows
var (
	RotateBytes   int64 = 32 << 20
	RotateBackups       = 6
)

var (
	mu        sync.Mutex
	file      *os.File                                // Init's open relay.log
	filePath  string                                  // …and its path
	checkedAt time.Time                               // last rotation check
	relay     func(event, format string, args ...any) // SetRelay
)

// Line: one row, newline-terminated.
func Line(event, format string, args ...any) string {
	return fmt.Sprintf("%s category=relay event=%s %s\n", time.Now().Format(time.RFC3339Nano), event, fmt.Sprintf(format, args...))
}

// SetRelay: the running relay writes every row from now on.
func SetRelay(logf func(event, format string, args ...any)) {
	mu.Lock()
	relay = logf
	mu.Unlock()
}

// Init keeps relay.log open for this process's rows; returns the close.
func Init() func() {
	path := Path()
	if path == "" {
		return func() {}
	}
	f, err := Open(path)
	if err != nil {
		return func() {}
	}
	mu.Lock()
	file, filePath, checkedAt = f, path, time.Now()
	mu.Unlock()
	return func() {
		mu.Lock()
		if file == f {
			file = nil
		}
		mu.Unlock()
		_ = f.Close()
	}
}

// WriteKept appends line to the file Init keeps open, if any (the relay's
// own rows; it has no fallback, so a test's relay writes nowhere).
func WriteKept(line string) bool {
	mu.Lock()
	defer mu.Unlock()
	if file == nil {
		return false
	}
	if time.Since(checkedAt) >= time.Second {
		checkedAt = time.Now()
		rotate(filePath)
		if cur, err := os.Stat(filePath); err != nil || !sameFile(file, cur) {
			if f, err := Open(filePath); err == nil {
				_ = file.Close()
				file = f
			}
		}
	}
	_, _ = file.WriteString(line)
	return true
}

func sameFile(f *os.File, cur os.FileInfo) bool {
	own, err := f.Stat()
	return err == nil && os.SameFile(own, cur)
}

// rotate shifts path → path.1 → … → path.RotateBackups once path reaches
// RotateBytes. The size is checked again under the lock: another process
// may have rotated it just now.
func rotate(path string) {
	if info, err := os.Stat(path); err != nil || info.Size() < RotateBytes {
		return
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return
	}
	defer lock.Close()
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX) != nil {
		return
	}
	defer func() { _ = syscall.Flock(int(lock.Fd()), syscall.LOCK_UN) }()
	if info, err := os.Stat(path); err != nil || info.Size() < RotateBytes {
		return
	}
	for i := RotateBackups; i >= 1; i-- {
		src := path
		if i > 1 {
			src = fmt.Sprintf("%s.%d", path, i-1)
		}
		_ = os.Rename(src, fmt.Sprintf("%s.%d", path, i))
	}
}

// Logf writes one row.
func Logf(event, format string, args ...any) {
	mu.Lock()
	r, f := relay, file
	mu.Unlock()
	if r != nil {
		r(event, format, args...)
		return
	}
	line := Line(event, format, args...)
	fmt.Fprint(os.Stderr, line)
	if f != nil && WriteKept(line) {
		return
	}
	if path := Path(); path != "" {
		rotate(path)
		if opened, err := Open(path); err == nil {
			_, _ = opened.WriteString(line)
			_ = opened.Close()
		}
	}
}

// Open: owner-only. The rows name devices, attachments, worktree paths and
// ticket ids, and carry CLI error text; a file made 0644 before is
// tightened when opened.
func Open(path string) (*os.File, error) {
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err == nil {
		_ = f.Chmod(0o600)
	}
	return f, err
}

// ErrText: err's message, "" for nil (a row's err="" field).
func ErrText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
