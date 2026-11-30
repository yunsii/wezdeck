package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestContactSuggestCachesPluginResult(t *testing.T) {
	tmp := t.TempDir()
	count := filepath.Join(tmp, "count")
	script := filepath.Join(tmp, "suggest.sh")
	content := "#!/bin/sh\nprintf 'x\\n' >> \"$COUNT_FILE\"\nsleep 0.1\nprintf '%s\\n' '{\"ok\":true,\"items\":[{\"name\":\"Alice\",\"default_name\":\"爱丽丝\",\"email\":\"alice@example.com\",\"open_id\":\"ou_private\"}]}'\n"
	if err := os.WriteFile(script, []byte(content), 0o700); err != nil {
		t.Fatal(err)
	}
	status := filepath.Join(tmp, "status.sh")
	if err := os.WriteFile(status, []byte("#!/bin/sh\nprintf '%s\\n' '{\"ok\":true,\"identity\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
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
	t.Setenv("COUNT_FILE", count)
	contactSuggestCache.Lock()
	contactSuggestCache.items = map[string]contactCacheEntry{}
	contactSuggestCache.verifiedKey = ""
	contactSuggestCache.Unlock()
	args := json.RawMessage(`{"query":"ali","locale":"en_us"}`)
	first, err := contactSuggest(args)
	if err != nil {
		t.Fatal(err)
	}
	public, err := json.Marshal(first)
	if err != nil || !strings.Contains(string(public), `"default_name":"爱丽丝"`) || strings.Contains(string(public), "ou_private") {
		t.Fatalf("contact response lost default name or exposed a private ID: %v", err)
	}
	if _, err := contactSuggest(args); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(count)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "x\n" {
		t.Fatalf("plugin invoked %q times, want once", got)
	}
	var calls sync.WaitGroup
	for i := 0; i < 2; i++ {
		calls.Add(1)
		go func() {
			defer calls.Done()
			if _, err := contactSuggest(json.RawMessage(`{"query":"bob"}`)); err != nil {
				t.Error(err)
			}
		}()
	}
	calls.Wait()
	got, err = os.ReadFile(count)
	if err != nil || strings.Count(string(got), "x\n") != 2 {
		t.Fatalf("concurrent identical query invoked plugin more than once: %q, %v", got, err)
	}
	changedAt := time.Now().Add(2 * time.Second)
	if err := os.Chtimes(script, changedAt, changedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := contactSuggest(args); err != nil {
		t.Fatal(err)
	}
	got, err = os.ReadFile(count)
	if err != nil || strings.Count(string(got), "x\n") != 3 {
		t.Fatalf("plugin update reused stale contact cache: %q, %v", got, err)
	}
	if err := os.WriteFile(status, []byte("#!/bin/sh\nprintf '%s\\n' '{\"ok\":false}'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	contactSuggestCache.Lock()
	contactSuggestCache.verifiedAt = time.Now().Add(-16 * time.Minute)
	contactSuggestCache.Unlock()
	if _, err := contactSuggest(args); err == nil {
		t.Fatal("cached contacts survived an identity verification failure")
	}
	contactSuggestCache.Lock()
	remaining := len(contactSuggestCache.items)
	contactSuggestCache.Unlock()
	if remaining != 0 {
		t.Fatal("identity failure did not clear the contact cache")
	}
}

func TestContactSuggestDisabledPluginReturnsNoContacts(t *testing.T) {
	t.Setenv("WEZDECK_PLUGIN_REGISTRY", filepath.Join(t.TempDir(), "missing.json"))
	got, err := contactSuggest(json.RawMessage(`{"query":"Alice"}`))
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["enabled"] != false {
		t.Fatalf("disabled plugin returned %#v", got)
	}
}

func TestContactSuggestDeviceAllowlistAndExpiry(t *testing.T) {
	if got := contactCacheTTL(nil); got != 5*time.Minute {
		t.Fatalf("empty result ttl = %v", got)
	}
	if got := contactCacheTTL([]contactSuggestion{{Name: "Alice"}}); got != 24*time.Hour {
		t.Fatalf("positive result ttl = %v", got)
	}
}

func TestContactSuggestRejectsDeviceOutsideAllowlist(t *testing.T) {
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
	if !contactDeviceAllowed("device-b") || contactDeviceAllowed("device-a") || contactDeviceAllowed("") {
		t.Fatal("contact device allowlist did not require an exact approved ID")
	}
	r := &relay{authed: map[string]string{"client": "device-a"}}
	_, err := dispatchRPC(relayFrame{
		Cid: "client", Action: "contact.suggest", Args: json.RawMessage(`{"query":"Alice"}`),
	}, "test", r)
	if err == nil {
		t.Fatal("unlisted device read contact suggestions")
	}
}
