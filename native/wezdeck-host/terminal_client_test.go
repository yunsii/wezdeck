package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestTerminalClientThroughBridge(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "scripts/runtime/cli/wezdeck-terminal-client")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	script := `#!/bin/sh
case "$1" in
  status) printf '{"selected":"windows-terminal","options":[]}\n' ;;
  select) printf '{"selected":"%s","options":[]}\n' "$2" ;;
  *) exit 2 ;;
esac
`
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", root)
	t.Setenv("WEZDECK_RELAY_LOG_DIR", t.TempDir())
	for _, tc := range []struct {
		action  string
		payload json.RawMessage
		want    string
	}{
		{"status", json.RawMessage(`{}`), "windows-terminal"},
		{"select", json.RawMessage(`{"id":"wezterm"}`), "wezterm"},
	} {
		res := dispatch(request{Version: 2, Domain: "terminal", Action: tc.action, Payload: tc.payload})
		if !res.OK || res.Result.(map[string]any)["selected"] != tc.want {
			t.Fatalf("%s: got %+v, want selected=%s", tc.action, res, tc.want)
		}
	}
	if _, err := runTerminalClient("select", json.RawMessage(`{"id":"../../cmd.exe"}`)); err == nil {
		t.Fatal("accepted a path as a terminal plugin id")
	}
}
