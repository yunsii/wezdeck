package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func TestManagedWindowsShellLifecycleAndAgentGuard(t *testing.T) {
	root := t.TempDir()
	socket := filepath.Join(root, "tmux.sock")
	if out, err := tmux.Command(socket, "new-session", "-d", "-s", "managed", "-c", root, "bash", "-l").CombinedOutput(); err != nil {
		t.Fatalf("start tmux: %v %s", err, out)
	}
	t.Cleanup(func() { _ = tmux.Command(socket, "kill-server").Run() })
	if err := tmux.Command(socket, "set-option", "-t", "managed", "@wezterm_session_role", "managed").Run(); err != nil {
		t.Fatal(err)
	}
	id, err := tmux.Command(socket, "display-message", "-p", "-t", "managed", "#{window_id}").Output()
	if err != nil {
		t.Fatal(err)
	}
	windowID := strings.TrimSpace(string(id))
	pane, err := tmux.Command(socket, "display-message", "-p", "-t", windowID, "#{pane_id}").Output()
	if err != nil {
		t.Fatal(err)
	}
	paneID := strings.TrimSpace(string(pane))
	attention := filepath.Join(root, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	t.Setenv("WEZDECK_TEST_STACK_DIR", root)
	doc := map[string]any{"entries": map[string]any{"agent-1": map[string]any{
		"session_id": "agent-1", "tmux_socket": socket, "tmux_session": "managed",
		"tmux_pane": paneID, "status": "running",
	}}}
	raw, _ := json.Marshal(doc)
	if err := os.WriteFile(attention, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	windows, err := managedWindows()
	mine := func(rows []managedWindow) []managedWindow {
		filtered := []managedWindow{}
		for _, row := range rows {
			if row.Socket == socket {
				filtered = append(filtered, row)
			}
		}
		return filtered
	}
	windows = mine(windows)
	if err != nil || len(windows) != 1 || windows[0].Panes[0].Session != "agent-1" {
		t.Fatalf("window snapshot: %+v %v", windows, err)
	}
	request := func(action, target, name string, confirm bool) json.RawMessage {
		raw, _ := json.Marshal(map[string]any{
			"action": action, "socket": socket, "window": target, "name": name, "confirm": confirm,
		})
		return raw
	}
	if _, err := manageWindow(request("close", windowID, "", true)); err == nil {
		t.Fatal("closed an Agent window")
	}
	other, _ := json.Marshal(map[string]any{"entries": map[string]any{"other": map[string]any{
		"tmux_socket": socket, "tmux_pane": "%999",
	}}})
	if err := os.WriteFile(attention, other, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := tmux.Command(socket, "set-option", "-p", "-t", paneID, "@wezterm_pane_role", "agent-cli:claude").Run(); err != nil {
		t.Fatal(err)
	}
	if _, err := manageWindow(request("close", windowID, "", true)); err == nil {
		t.Fatal("closed a role-marked Agent window without attention state")
	}
	created, err := manageWindow(request("create", windowID, "", false))
	if err != nil {
		t.Fatal(err)
	}
	shellID := created.(map[string]any)["window"].(string)
	if _, err := manageWindow(request("rename", shellID, "Notes", false)); err != nil {
		t.Fatal(err)
	}
	if _, err := manageWindow(request("rename", shellID, "bad\nname", false)); err == nil {
		t.Fatal("accepted a control character in the window name")
	}
	windows, _ = managedWindows()
	windows = mine(windows)
	if len(windows) != 2 || windows[1].Name != "Notes" {
		t.Fatalf("shell window was not listed or renamed: %+v", windows)
	}
	if _, err := manageWindow(request("close", shellID, "", false)); err == nil {
		t.Fatal("closed without confirmation")
	}
	if _, err := manageWindow(request("close", shellID, "", true)); err != nil {
		t.Fatal(err)
	}
	windows, _ = managedWindows()
	windows = mine(windows)
	if len(windows) != 1 {
		t.Fatalf("shell window was not closed: %+v", windows)
	}
}
