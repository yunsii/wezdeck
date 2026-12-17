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

// PreCompact also fires when Claude starts a summary in the background: with
// a tool call of this turn open the session is working, not compacting.
func TestSessionDetailHidesPrecomputedCompaction(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	socket := filepath.Join(dir, "tmux.sock")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "t", fakeAgentBin(t, "claude", "cat")).CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	pane, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "t", "#{pane_id}").Output()
	project := filepath.Join(dir, ".claude", "projects", "-work")
	if err := os.MkdirAll(project, 0o755); err != nil {
		t.Fatal(err)
	}

	start := time.Now().Add(-10 * time.Minute)
	at := func(d time.Duration) string { return start.Add(d).UTC().Format(time.RFC3339Nano) }
	call := func(id string, d time.Duration) string {
		return `{"type":"assistant","timestamp":"` + at(d) + `","message":{"role":"assistant","content":[{"type":"tool_use","id":"` + id + `","name":"Bash","input":{"command":"sleep 600"}}]}}`
	}
	result := func(id string, d time.Duration) string {
		return `{"type":"user","timestamp":"` + at(d) + `","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"` + id + `","content":"ok"}]}}`
	}
	compactStarted := start.Add(time.Minute + time.Second).UnixMilli()
	for _, c := range []struct {
		name, id   string
		lines      []string
		compacting bool
	}{
		{"tool running", "pre-1", []string{call("a", time.Minute)}, false},
		{"one of two still running", "pre-2", []string{call("a", time.Minute), call("b", time.Minute), result("a", 2*time.Minute)}, false},
		{"no tool running", "pre-3", []string{call("a", 30*time.Second), result("a", time.Minute)}, true},
		{"call left open by an earlier turn", "pre-4", []string{call("a", -time.Hour)}, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(project, c.id+".jsonl"), []byte(strings.Join(c.lines, "\n")+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			doc, _ := json.Marshal(map[string]any{"entries": map[string]any{c.id: map[string]any{
				"session_id": c.id, "tmux_socket": socket, "tmux_session": "t", "tmux_pane": strings.TrimSpace(string(pane)),
				"status": "running", "running_kind": "compacting", "ts": compactStarted,
				"turn_started": start.UnixMilli(), "compact_started": compactStarted, "compact_from": "running"}}})
			if err := os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600); err != nil {
				t.Fatal(err)
			}
			got, err := sessionDetail(json.RawMessage(`{"id":"` + c.id + `"}`))
			if err != nil {
				t.Fatal(err)
			}
			out := got.(map[string]any)
			_, since := out["compact_started"]
			if since != c.compacting || (out["running_kind"] == "compacting") != c.compacting {
				t.Fatalf("compact_started=%v running_kind=%v, want compacting=%v", out["compact_started"], out["running_kind"], c.compacting)
			}
			if out["status"] != "running" || out["turn_started"] != start.UnixMilli() {
				t.Fatalf("status=%v turn_started=%v", out["status"], out["turn_started"])
			}
		})
	}
}
