package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// fakeAgentBin links program (cat, python3, …) under an agent binary name, so
// a test pane's process is named like a real agent (/proc/<pid>/comm is the
// exec'd file's name): guardSession only writes into panes running one.
func fakeAgentBin(t *testing.T, name, program string) string {
	t.Helper()
	target, err := exec.LookPath(program)
	if err != nil {
		t.Skipf("%s not installed", program)
	}
	if resolved, err := filepath.EvalSymlinks(target); err == nil {
		target = resolved
	}
	link := filepath.Join(t.TempDir(), name)
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	return link
}

// A pane whose agent is gone (a REPL or plain program left in the
// foreground, a recycled pane id) takes no text, keys or respawns.
func TestSendRefusesAPaneWithoutAnAgent(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	socket := filepath.Join(dir, "tmux.sock")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "t", "cat").CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	pane, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "t", "#{pane_id}").Output()
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{"sess-1": map[string]any{
		"session_id": "sess-1", "tmux_socket": socket, "tmux_session": "t",
		"tmux_pane": strings.TrimSpace(string(pane)), "status": "running", "agent_name": "claude"}}})
	if err := os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	if _, err := sendToSession(json.RawMessage(`{"id":"sess-1","text":"rm -rf ~"}`)); err == nil || !strings.Contains(err.Error(), "agent pane is unavailable") {
		t.Fatalf("a pane with no agent process must refuse input, got %v", err)
	}
}

// The test stack's stand-in sessions (cat, python) keep taking writes there,
// and only there: the switch needs a private attention file as well.
func TestFakeAgentPanesOnlyOnATestStack(t *testing.T) {
	t.Setenv("WEZDECK_TEST_FAKE_AGENT_PANES", "1")
	t.Setenv("WEZDECK_ATTENTION_FILE", "")
	if fakeAgentPanes() {
		t.Fatal("the switch must not apply without a private attention file")
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(t.TempDir(), "attention.json"))
	if !fakeAgentPanes() {
		t.Fatal("a test stack relay should accept stand-in agent panes")
	}
}
