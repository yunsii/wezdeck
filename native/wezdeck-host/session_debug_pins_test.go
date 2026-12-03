package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func TestDebugUnavailablePaneWithoutAttentionStaysListed(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	attPath := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", attPath)
	socket := filepath.Join(dir, "tmux.sock")
	agent := filepath.Join(dir, "claude")
	if out, err := exec.Command("cp", "/usr/bin/cat", agent).CombinedOutput(); err != nil {
		t.Fatalf("fake agent: %s: %v", out, err)
	}
	run := func(args ...string) string {
		t.Helper()
		out, err := exec.Command("tmux", append([]string{"-S", socket}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %s: %v", args, out, err)
		}
		return strings.TrimSpace(string(out))
	}
	run("new-session", "-d", "-s", "work", "-x", "100", "-y", "20", agent)
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	anchorPane := run("display-message", "-p", "-t", "work", "#{pane_id}")
	debugPane := run("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "work:", "-n", "debug", agent)
	plainPane := run("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "work:", "-n", "plain", agent)
	debugID := "11111111-1111-4111-8111-111111111111"
	plainID := "22222222-2222-4222-8222-222222222222"
	run("set-option", "-p", "-t", debugPane, "@wezterm_agent_session_id", debugID)
	run("set-option", "-p", "-t", debugPane, "@wezterm_pane_role", "agent-cli:claude_sub2api")
	run("set-option", "-p", "-t", debugPane, "@wezdeck_debug_unavailable", "1")
	run("set-window-option", "-t", debugPane, "@wezterm_window_agent_profile", "claude_sub2api")
	run("set-option", "-p", "-t", plainPane, "@wezterm_agent_session_id", plainID)
	anchor := attention.Entry{SessionID: "anchor", TmuxSocket: socket, TmuxSession: "work", TmuxPane: anchorPane, AgentName: "claude", Status: "idle"}
	data, _ := json.Marshal(map[string]any{"entries": map[string]attention.Entry{"anchor": anchor}, "recent": []any{}})
	if err := os.WriteFile(attPath, data, 0600); err != nil {
		t.Fatal(err)
	}
	listed, err := listSessionsFor(false)
	if err != nil {
		t.Fatal(err)
	}
	cards := listed.(map[string]any)["sessions"].([]sessionCard)
	found := map[string]sessionCard{}
	for _, card := range cards {
		found[card.ID] = card
	}
	if card, ok := found[debugID]; !ok || card.AgentProfile != "claude_sub2api" || card.TmuxPane != debugPane {
		t.Fatalf("debug pane missing or misclassified: %+v", card)
	}
	if card, ok := found[plainID]; !ok || card.TmuxPane != plainPane {
		t.Fatalf("running pinned pane without attPath must be recovered: %+v", card)
	}
	if _, err := sessionDetailFor(json.RawMessage(`{"id":"`+debugID+`"}`), false); err != nil {
		t.Fatalf("recovered debug session detail is unavailable: %v", err)
	}
	run("set-option", "-p", "-t", plainPane, "@wezterm_agent_session_id", debugID)
	listed, err = listSessionsFor(false)
	if err != nil {
		t.Fatal(err)
	}
	for _, card := range listed.(map[string]any)["sessions"].([]sessionCard) {
		if card.ID == debugID && card.TmuxPane != debugPane {
			t.Fatalf("ordinary duplicate pin shadowed the debug pane: %+v", card)
		}
	}
	run("set-option", "-p", "-t", debugPane, "@wezdeck_debug_unavailable", "0")
	listed, err = listSessionsFor(false)
	if err != nil {
		t.Fatal(err)
	}
	foundDebug := false
	for _, card := range listed.(map[string]any)["sessions"].([]sessionCard) {
		if card.ID == debugID {
			foundDebug = true
			if card.TmuxPane != debugPane {
				t.Fatalf("debug pane moved to duplicate pin: %+v", card)
			}
		}
	}
	if !foundDebug {
		t.Fatal("running pinned pane disappeared after its debug marker was removed")
	}
}
