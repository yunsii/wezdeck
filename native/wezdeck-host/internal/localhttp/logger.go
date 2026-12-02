package localhttp

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// NewLogger writes slog records in the shape every WezDeck log shares
// (ts= level= message= category= …; diagnosticField reads it) by appending to
// path — the WSL runtime.log, which the diagnostics view already merges.
// The file is opened per record, so the shell side's rotation never strands it.
func NewLogger(path string) *slog.Logger {
	handler := slog.NewTextHandler(&appendWriter{path: path}, &slog.HandlerOptions{
		Level: slog.LevelInfo,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			if len(groups) > 0 {
				return a
			}
			switch a.Key {
			case slog.TimeKey:
				return slog.String("ts", a.Value.Time().Format("2006-01-02 15:04:05.000"))
			case slog.LevelKey:
				return slog.String("level", strings.ToLower(a.Value.String()))
			case slog.MessageKey:
				return slog.String("message", a.Value.String())
			}
			return a
		},
	})
	return slog.New(handler).With("source", "wezdeck-local")
}

type appendWriter struct {
	mu   sync.Mutex
	path string
}

func (w *appendWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	_ = os.MkdirAll(filepath.Dir(w.path), 0o755)
	file, err := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		// a log that cannot be written must not fail the request
		return len(p), nil
	}
	defer file.Close()
	return file.Write(p)
}
