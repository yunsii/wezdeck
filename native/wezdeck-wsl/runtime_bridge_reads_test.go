package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRuntimeBridgeReadsRemainAvailable(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	attention := filepath.Join(home, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	writeHistoryFixture(t, attention, `{"entries":{"s1":{"session_id":"s1","tmux_pane":"%1","future_field":"preserved"}},"recent":[]}`)
	result, err := sessionAttentionSnapshot()
	if err != nil || !result.(map[string]any)["available"].(bool) {
		t.Fatalf("session snapshot: %v %v", result, err)
	}
	if got := string(result.(map[string]any)["entries"].(json.RawMessage)); !strings.Contains(got, `"future_field":"preserved"`) {
		t.Fatalf("session snapshot dropped an unknown field: %s", got)
	}
	res := dispatch(request{Version: 2, Domain: "session", Action: "snapshot", Payload: json.RawMessage(`{}`)})
	if !res.OK {
		t.Fatalf("session snapshot bridge: %+v", res)
	}
	path := filepath.Join(home, ".local", "state", "wezterm-runtime", "logs", "runtime.log")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 503; i++ {
		_, _ = fmt.Fprintf(file, "line-%03d\n", i)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	lines, err := runtimeLogTail()
	if err != nil || len(lines.([]string)) != 500 || lines.([]string)[0] != "line-003" || lines.([]string)[499] != "line-502" {
		t.Fatalf("runtime log tail: %v %v", lines, err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	lines, err = runtimeLogTail()
	if err != nil || len(lines.([]string)) != 0 {
		t.Fatalf("missing runtime log: %v %v", lines, err)
	}
	if err := os.Remove(attention); err != nil {
		t.Fatal(err)
	}
	result, err = sessionAttentionSnapshot()
	if err != nil || result.(map[string]any)["available"].(bool) {
		t.Fatalf("missing attention state: %v %v", result, err)
	}
	writeHistoryFixture(t, attention, "not json")
	result, err = sessionAttentionSnapshot()
	if err != nil || result.(map[string]any)["available"].(bool) {
		t.Fatalf("invalid attention state: %v %v", result, err)
	}
}
