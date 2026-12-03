// Package hostlog writes wezdeck-host's `ts category=relay event=… key=value`
// rows (docs/logging-conventions.md) to stderr and relay.log. The running
// relay takes them over (SetRelay); a process without one — the Runtime
// bridge, `serve`, `local` — writes them to relay.log itself, so local writes
// and timings are on record next to remote ones.
package hostlog

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Path: where relay.log lives ("" = nowhere); main sets it.
var Path = func() string { return "" }

var (
	mu    sync.Mutex
	file  *os.File                                // Init's open relay.log
	relay func(event, format string, args ...any) // SetRelay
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
	file = f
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
	if f != nil {
		_, _ = f.WriteString(line)
		return
	}
	if path := Path(); path != "" {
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
