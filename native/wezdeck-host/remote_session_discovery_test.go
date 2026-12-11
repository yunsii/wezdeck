package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestPinnedAgentSurvivesAttentionArchiveEviction(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	cat, err := exec.LookPath("cat")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(cat, filepath.Join(bin, "codex")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "tmux.sock")
	for _, item := range []struct{ name, command, id string }{
		{"tracked", filepath.Join(bin, "codex"), "tracked-session"},
		{"evicted", filepath.Join(bin, "codex"), "evicted-session"},
		{"shell", cat, "stale-shell-pin"},
	} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", item.name, item.command).CombinedOutput(); err != nil {
			t.Fatalf("tmux %s: %s", item.name, out)
		}
		pane, err := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", item.name, "#{pane_id}").Output()
		if err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("tmux", "-S", socket, "set-option", "-p", "-t", strings.TrimSpace(string(pane)), "@wezterm_agent_session_id", item.id).CombinedOutput(); err != nil {
			t.Fatalf("pin %s: %s", item.name, out)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	trackedPane, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "tracked", "#{pane_id}").Output()
	doc, err := json.Marshal(map[string]any{"entries": map[string]any{"tracked-session": map[string]any{
		"session_id": "tracked-session", "tmux_socket": socket, "tmux_session": "tracked",
		"tmux_pane": strings.TrimSpace(string(trackedPane)), "status": "running", "agent_name": "codex",
	}}, "recent": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	attention := filepath.Join(dir, "attention.json")
	if err := os.WriteFile(attention, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	got := map[string]string{}
	for _, card := range cards {
		got[card.ID] = card.Status
	}
	if !reflect.DeepEqual(got, map[string]string{"tracked-session": "running", "evicted-session": "idle"}) || len(cards) != 2 {
		t.Fatalf("want tracked and recovered agent once each, no shell pin: %+v", cards)
	}
	detail, err := sessionDetail(json.RawMessage(`{"id":"evicted-session"}`))
	if err != nil {
		t.Fatalf("recovered session detail: %v", err)
	}
	if detail.(map[string]any)["status"] != "idle" || detail.(map[string]any)["read_only"] == true {
		t.Fatalf("recovered session should remain usable: %+v", detail)
	}
	if _, offered := detail.(map[string]any)["focus"]; offered {
		t.Fatalf("Runtime focus requires an attention record: %+v", detail)
	}
}

// tmux restarted and renumbered panes: the entry still names its old pane id,
// which now belongs to another tmux session running another agent, while the
// resumed agent advertises its pin on a new pane. The card follows the pin
// instead of vanishing (2026-12-12).
func TestEntryFollowsPinAfterPaneRenumber(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	cat, err := exec.LookPath("cat")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(cat, filepath.Join(bin, "codex")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "tmux.sock")
	pane := map[string]string{}
	for _, item := range []struct{ name, id string }{
		{"other", "other-session"},
		{"moved", "moved-session"},
	} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", item.name, filepath.Join(bin, "codex")).CombinedOutput(); err != nil {
			t.Fatalf("tmux %s: %s", item.name, out)
		}
		id, err := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", item.name, "#{pane_id}").Output()
		if err != nil {
			t.Fatal(err)
		}
		pane[item.name] = strings.TrimSpace(string(id))
		if out, err := exec.Command("tmux", "-S", socket, "set-option", "-p", "-t", pane[item.name], "@wezterm_agent_session_id", item.id).CombinedOutput(); err != nil {
			t.Fatalf("pin %s: %s", item.name, out)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	// the moved session's entry: the other session's pane id, its old tmux session name
	doc, err := json.Marshal(map[string]any{"entries": map[string]any{"moved-session": map[string]any{
		"session_id": "moved-session", "tmux_socket": socket, "tmux_session": "moved-before-restart",
		"tmux_pane": pane["other"], "status": "done", "agent_name": "codex",
	}}, "recent": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	attention := filepath.Join(dir, "attention.json")
	if err := os.WriteFile(attention, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, card := range list.(map[string]any)["sessions"].([]sessionCard) {
		got[card.ID] = card.TmuxPane
	}
	if got["moved-session"] != pane["moved"] {
		t.Fatalf("moved session should list on its pin's pane %s: %+v", pane["moved"], got)
	}
	if got["other-session"] != pane["other"] {
		t.Fatalf("the other pane keeps its own session: %+v", got)
	}
}
