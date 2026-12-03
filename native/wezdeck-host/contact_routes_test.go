package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// the relay asks internal/contact whether the calling device may read
// suggestions before it routes contact.suggest
func TestContactSuggestRouteChecksTheDevice(t *testing.T) {
	tmp := t.TempDir()
	allow := filepath.Join(tmp, "allow.sh")
	if err := os.WriteFile(allow, []byte("#!/bin/sh\nread device\n[ \"$device\" = device-b ] && printf '{\"ok\":true}\\n' || printf '{\"ok\":false}\\n'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	registry := filepath.Join(tmp, "registry.json")
	manifest := fmt.Sprintf(`{"plugins":[{"id":"lark-contacts","enabled":true,"dir":%q,"manifest":{"cli":{"suggest":"suggest.sh","status":"status.sh","allow":"allow.sh"}}}]}`, tmp)
	if err := os.WriteFile(registry, []byte(manifest), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_PLUGIN_REGISTRY", registry)
	t.Setenv("WEZDECK_RELAY_OPEN_READS", "1")
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(t.TempDir(), "attention.json"))
	r := &relay{authed: map[string]string{"client": "device-a"}}
	_, err := dispatchRPC(relayFrame{
		Cid: "client", Action: "contact.suggest", Args: json.RawMessage(`{"query":"Alice"}`),
	}, "test", r)
	if err == nil {
		t.Fatal("unlisted device read contact suggestions")
	}
}
