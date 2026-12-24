package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPaneClosedErrorCarriesExitNote(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_PANE_EXITS_DIR", dir)
	started := time.Now()

	if got := paneClosedError("%96", started).Error(); got != "the agent pane closed while starting" {
		t.Fatalf("no note: %q", got)
	}
	path := filepath.Join(dir, "96.txt")
	if err := os.WriteFile(path, []byte("127\nagent-launcher: codex 命令找不到（等了 75s）\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	want := "the agent pane closed while starting (exit 127): agent-launcher: codex 命令找不到（等了 75s）"
	if got := paneClosedError("%96", started).Error(); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	// a note left by an earlier pane with the same id is not this launch's
	old := started.Add(-2 * time.Hour)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	if got := paneClosedError("%96", started).Error(); got != "the agent pane closed while starting" {
		t.Fatalf("stale note used: %q", got)
	}
}
