package contact

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// No test writes the real ~/.local/state cache.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "contact-cache")
	if err != nil {
		panic(err)
	}
	os.Setenv("WEZDECK_CONTACT_CACHE", filepath.Join(dir, "default.json"))
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func resetMemory() {
	contactSuggestCache.Lock()
	contactSuggestCache.items = map[string]contactCacheEntry{}
	contactSuggestCache.verifiedKey = ""
	contactSuggestCache.verifiedAt = time.Time{}
	contactSuggestCache.loadedFrom = ""
	contactSuggestCache.people = nil
	contactSuggestCache.Unlock()
}

// installFakePlugin: a suggest plugin answering every query with `people`,
// counting its calls in COUNT_FILE.
func installFakePlugin(t *testing.T, people string) string {
	t.Helper()
	tmp := t.TempDir()
	count := filepath.Join(tmp, "count")
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(tmp, name), []byte(body), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	write("suggest.sh", "#!/bin/sh\nprintf 'x\\n' >> \"$COUNT_FILE\"\nprintf '%s\\n' '{\"ok\":true,\"items\":"+people+"}'\n")
	write("status.sh", "#!/bin/sh\nprintf '%s\\n' '{\"ok\":true,\"identity\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"}'\n")
	write("allow.sh", "#!/bin/sh\nprintf '{\"ok\":true}\\n'\n")
	registry := filepath.Join(tmp, "registry.json")
	manifest := fmt.Sprintf(`{"plugins":[{"id":"lark-contacts","enabled":true,"dir":%q,"manifest":{"cli":{"suggest":"suggest.sh","status":"status.sh","allow":"allow.sh"}}}]}`, tmp)
	if err := os.WriteFile(registry, []byte(manifest), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_PLUGIN_REGISTRY", registry)
	t.Setenv("COUNT_FILE", count)
	return count
}

func calls(t *testing.T, count string) int {
	raw, _ := os.ReadFile(count)
	return strings.Count(string(raw), "x\n")
}

func items(t *testing.T, out any) []contactSuggestion {
	t.Helper()
	m, ok := out.(map[string]any)
	if !ok {
		t.Fatalf("result %T", out)
	}
	list, _ := m["items"].([]contactSuggestion)
	return list
}

// A restart (every release) used to drop the whole cache: a repeated query
// called lark-cli again, 1.2–3.5 s (2026-12-09). The cache now survives it,
// and a `local` query matches people seen before without calling lark-cli.
func TestContactCacheSurvivesRestartAndAnswersLocally(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "contact-cache.json")
	t.Setenv("WEZDECK_CONTACT_CACHE", cache)
	resetMemory()
	count := installFakePlugin(t, `[{"name":"Alice Zhang","default_name":"张爱丽","email":"alice@example.com"},{"name":"Bob","default_name":"鲍勃","email":"bob@example.com"}]`)
	if _, err := Suggest(json.RawMessage(`{"query":"zhang"}`)); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(cache); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("cache file: %v %v", st, err)
	}

	resetMemory() // the host restarted
	out, err := Suggest(json.RawMessage(`{"query":"zhang"}`))
	if err != nil || len(items(t, out)) != 2 || calls(t, count) != 1 {
		t.Fatalf("repeated query after restart: %v items=%v calls=%d", err, out, calls(t, count))
	}
	// a new query, local: people seen before, no lark-cli call
	out, err = Suggest(json.RawMessage(`{"query":"爱丽","local":true}`))
	got := items(t, out)
	if err != nil || len(got) != 1 || got[0].Name != "Alice Zhang" || calls(t, count) != 1 {
		t.Fatalf("local match: %v %+v calls=%d", err, got, calls(t, count))
	}
	out, _ = Suggest(json.RawMessage(`{"query":"bo","local":true}`))
	if got := items(t, out); len(got) != 1 || got[0].Email != "bob@example.com" {
		t.Fatalf("local prefix match: %+v", got)
	}
	out, _ = Suggest(json.RawMessage(`{"query":"carol","local":true}`))
	if got := items(t, out); len(got) != 0 || calls(t, count) != 1 {
		t.Fatalf("local miss must not search: %+v calls=%d", got, calls(t, count))
	}
}

// Another identity never reads the people the first one searched.
func TestContactCacheIsBoundToTheIdentity(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "contact-cache.json")
	t.Setenv("WEZDECK_CONTACT_CACHE", cache)
	other := `{"v":1,"identity":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","verified_at":0,"queries":{},"people":[{"name":"Mallory","seen":1}]}`
	if err := os.WriteFile(cache, []byte(other), 0o600); err != nil {
		t.Fatal(err)
	}
	resetMemory()
	installFakePlugin(t, `[]`)
	out, err := Suggest(json.RawMessage(`{"query":"mal","local":true}`))
	if err != nil || len(items(t, out)) != 0 {
		t.Fatalf("another identity's people leaked: %v %v", err, out)
	}
}
