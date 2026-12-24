package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// paneExitsDir holds one note per Web agent pane that exited non-zero,
// written by scripts/runtime/pane-exit-keep.sh just before it kills the
// pane: line 1 the exit status, line 2 the last message the pane printed.
func paneExitsDir() string {
	if dir := os.Getenv("WEZDECK_PANE_EXITS_DIR"); dir != "" {
		return dir
	}
	state := os.Getenv("XDG_STATE_HOME")
	if state == "" {
		home, _ := os.UserHomeDir()
		state = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(state, "wezdeck", "pane-exits")
}

// paneExitNote reads the note for pane when it was written at or after
// since (a minute of slack: a launcher that fails at once can exit before
// the ready wait starts); tmux reuses pane ids after a server restart, so
// a note much older than that belongs to another pane.
func paneExitNote(pane string, since time.Time) (status, line string, ok bool) {
	path := filepath.Join(paneExitsDir(), strings.TrimPrefix(pane, "%")+".txt")
	st, err := os.Stat(path)
	if err != nil || st.ModTime().Before(since.Add(-time.Minute)) {
		return "", "", false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", "", false
	}
	status, line, _ = strings.Cut(strings.TrimRight(string(raw), "\n"), "\n")
	return strings.TrimSpace(status), strings.TrimSpace(line), true
}

// paneClosedError is what the page shows when the agent pane went away
// during start-up: the pane's own last message when one was kept.
func paneClosedError(pane string, since time.Time) error {
	const base = "the agent pane closed while starting"
	status, line, ok := paneExitNote(pane, since)
	switch {
	case !ok:
		return fmt.Errorf("%s", base)
	case line == "":
		return fmt.Errorf("%s (exit %s)", base, status)
	default:
		return fmt.Errorf("%s (exit %s): %s", base, status, line)
	}
}
