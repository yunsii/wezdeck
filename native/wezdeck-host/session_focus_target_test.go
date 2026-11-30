package main

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestSessionFocusTargetUsesAttentionOwnership(t *testing.T) {
	path := filepath.Join(t.TempDir(), "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", path)
	writeHistoryFixture(t, path, `{"entries":{"live":{"session_id":"live","tmux_socket":"/tmp/socket","tmux_pane":"%1"}},"recent":[{"session_id":"old","tmux_socket":"/tmp/socket","tmux_pane":"%2","archived_ts":42}]}`)
	for _, test := range []struct {
		args string
		pane string
	}{
		{`{"session_id":"live"}`, "%1"},
		{`{"session_id":"old","recent":true,"archived_ts":42}`, "%2"},
		{`{"session_id":"old","recent":true,"archived_ts":43}`, ""},
		{`{"session_id":"missing"}`, ""},
	} {
		result, err := sessionFocusTarget(json.RawMessage(test.args))
		if test.pane == "" {
			if err == nil {
				t.Fatalf("%s unexpectedly resolved: %v", test.args, result)
			}
			continue
		}
		if err != nil || result.(map[string]any)["tmux_pane"] != test.pane {
			t.Fatalf("%s: %v %v", test.args, result, err)
		}
	}
	res := dispatch(request{Version: 2, Domain: "session", Action: "focus_target", Payload: json.RawMessage(`{"session_id":"live"}`)})
	if !res.OK || res.Result.(map[string]any)["tmux_pane"] != "%1" {
		t.Fatalf("bridge focus target: %+v", res)
	}
}
