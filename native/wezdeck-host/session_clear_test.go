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

// A pinned session /new'd from the Web: between the clear hook and the next
// list poll the session still names the old chat. Its detail must move to
// the new chat (replaced_by → bind → retry), not replay the pinned old chat
// read-only — the page showed 只读 for ~5 s (2026-12-01, relay.log 16:57:28).
func TestPinnedSessionDetailFollowsClearBeforeListPoll(t *testing.T) {
	useTempSessionStore(t)
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	if err := os.Symlink(cat, filepath.Join(bin, "claude")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "agent", "-c", dir, filepath.Join(bin, "claude")).CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOut, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "agent", "#{pane_id}").Output()
	pane := strings.TrimSpace(string(paneOut))
	project := filepath.Join(dir, ".claude", "projects", "-fixture")
	_ = os.MkdirAll(project, 0o700)
	line := `{"type":"user","cwd":"` + dir + `","message":{"role":"user","content":"old"}}` + "\n"
	if err := os.WriteFile(filepath.Join(project, "before-clear.jsonl"), []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	bindLiveChats([]chatObservation{{AgentID: "before-clear", Family: "claude",
		Pane: wdPane{Socket: socket, TmuxSession: "agent", Pane: pane}, Worktree: dir}})
	sid := currentSessionStore().ByAgent["before-clear"]
	if _, err := updateSessionAnnotation(sid, func(v *sessionAnnotation) { v.Tags = []string{"saved"} }); err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "before-clear", "tmux_socket": socket, "tmux_session": "agent", "tmux_pane": pane,
			"last_status": "done", "archived_ts": 100, "cleared_to": "new-after-clear"},
	}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond)
	args, _ := json.Marshal(map[string]any{"id": sid})
	res, err := callWithSession(args, sessionDetail)
	if err != nil {
		t.Fatal(err)
	}
	got := res.(map[string]any)
	if got["read_only"] == true || got["id"] != "new-after-clear" {
		t.Fatalf("want the new chat, writable; got id=%v read_only=%v replaced_by=%v", got["id"], got["read_only"], got["replaced_by"])
	}
	if cur := currentSessionStore().Sessions[sid].current(); cur == nil || cur.AgentID != "new-after-clear" {
		t.Fatalf("session should now run the new chat: %+v", cur)
	}
	// the old chat asked for by name is still history (read-only)
	old, _ := json.Marshal(map[string]any{"id": sid, "chat": "before-clear"})
	if res, err := callWithSession(old, sessionDetail); err != nil || res.(map[string]any)["read_only"] != true {
		t.Fatalf("earlier chat should stay readable history: %v %v", res, err)
	}
}
