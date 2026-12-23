package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// After a restart tmux renumbers panes, so an archived row from another tmux
// session can name the same %N. The cleared row carries no tmux_session; its
// gaps must not be filled from that stranger, or the new chat names a tmux
// session the pane is not in and every send fails "pane is gone"
// (2026-12-23: fe1 /clear on %52 took forge's session, window and branch).
func TestClearedPaneIgnoresMetaFromRecycledPaneID(t *testing.T) {
	useTempSessionStore(t)
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	if err := os.Symlink(cat, filepath.Join(bin, "claude")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "agent", "-n", "live-window", filepath.Join(bin, "claude")).CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOut, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "agent", "#{pane_id}").Output()
	pane := strings.TrimSpace(string(paneOut))
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "stranger", "tmux_socket": socket, "tmux_session": "other-before-restart", "tmux_pane": pane,
			"window_name": "other-window", "git_branch": "dev/other", "last_status": "done", "archived_ts": 300,
			"cleared_to": "new-after-clear"},
		{"session_id": "before-clear", "tmux_socket": socket, "tmux_pane": pane,
			"last_status": "done", "archived_ts": 200, "cleared_to": "new-after-clear"},
	}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond)
	entries, err := liveSessions()
	if err != nil {
		t.Fatal(err)
	}
	e, ok := entries["new-after-clear"]
	if !ok {
		t.Fatalf("new chat not listed: %+v", entries)
	}
	if e.TmuxSession != "agent" || e.WindowName == "other-window" || e.GitBranch == "dev/other" {
		t.Fatalf("took meta from the recycled pane id: session=%q window=%q branch=%q", e.TmuxSession, e.WindowName, e.GitBranch)
	}
	if _, err := sendToSession(json.RawMessage(`{"id":"new-after-clear","text":"first message"}`)); err != nil {
		t.Fatalf("the new chat must take input: %v", err)
	}
}
