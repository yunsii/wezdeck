package main

import (
	"encoding/json"
	"testing"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/collab"
)

// The loopback Runtime reaches `ticket api` through the bridge's own case
// list (serve.go), not collab.Flags: a read added to one but not the other
// answered the desktop with unknown_action (collab.graph, 2026-12-01).
func TestBridgeServesEveryCollabRead(t *testing.T) {
	t.Setenv("TICKETS_ROOT", t.TempDir())
	for action := range collab.Flags {
		res := dispatch(request{Version: 2, Domain: "collab", Action: action, Payload: json.RawMessage(`{}`)})
		if res.Status == "unknown_action" {
			t.Errorf("bridge does not serve collab.%s (add it to serve.go)", action)
		}
	}
}
