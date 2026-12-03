package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClearAttentionValidates(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	os.WriteFile(filepath.Join(dir, "attention.json"), []byte(`{"entries":{}}`), 0o600)
	for _, id := range []string{"", "../x", "a b", strings.Repeat("a", 200)} {
		raw, _ := json.Marshal(map[string]string{"id": id})
		if _, err := clearAttention(raw); err == nil || !strings.Contains(err.Error(), "bad session id") {
			t.Fatalf("id %q: want bad session id, got %v", id, err)
		}
	}
	if _, err := clearAttention([]byte(`{"id":"not-listed"}`)); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("unlisted session: %v", err)
	}
}

// the page's seen-ack names the ts and status it saw: a newer state (a fresh
// question, the next turn) must stay
func TestClearAttentionSkipsChangedEntry(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", path)
	doc := `{"entries":{"s1":{"session_id":"s1","status":"waiting","ts":200,"tmux_socket":"/x","tmux_session":"a","tmux_pane":"%1"}}}`
	os.WriteFile(path, []byte(doc), 0o600)
	for _, args := range []string{
		`{"id":"s1","ts":100,"status":"done"}`, // saw an older done
		`{"id":"s1","ts":200,"status":"done"}`, // same ts, not done (now waiting)
		`{"id":"s1","ts":100}`,                 // ts only
	} {
		got, err := clearAttention([]byte(args))
		if err != nil {
			t.Fatalf("%s: %v", args, err)
		}
		if m := got.(map[string]any); m["skipped"] != "changed" {
			t.Fatalf("%s: want skipped, got %v", args, m)
		}
	}
	after, _ := os.ReadFile(path)
	if string(after) != doc {
		t.Fatalf("attention file changed: %s", after)
	}
}

// the real script against the fixture: a matching ts archives the entry
func TestClearAttentionRemovesThroughScript(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", path)
	root, _ := filepath.Abs(filepath.Join("..", ".."))
	t.Setenv("WEZDECK_REPO", root)
	doc := `{"version":1,"entries":{"s1":{"session_id":"s1","status":"done","ts":200,"tmux_socket":"/x","tmux_session":"a","tmux_pane":"%1"}},"recent":[]}`
	os.WriteFile(path, []byte(doc), 0o600)
	got, err := clearAttention([]byte(`{"id":"s1","ts":200,"status":"done"}`))
	if err != nil {
		t.Fatal(err)
	}
	if m := got.(map[string]any); m["skipped"] != nil {
		t.Fatalf("want removed, got %v", m)
	}
	after, _ := os.ReadFile(path)
	if strings.Contains(string(after), `"s1":{`) {
		t.Fatalf("entry still live: %s", after)
	}
}

// the script reading another ts than the host (another file, or the entry
// moved on in between) is a skip the page sees, not an ok (2026-12-03)
func TestClearAttentionReportsScriptSkip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", path)
	root := filepath.Join(dir, "repo")
	scripts := filepath.Join(root, "scripts", "runtime")
	os.MkdirAll(scripts, 0o700)
	os.WriteFile(filepath.Join(scripts, "attention-jump.sh"), []byte("echo 'forget=skipped current_ts=none state=/elsewhere'\n"), 0o700)
	t.Setenv("WEZDECK_REPO", root)
	doc := `{"entries":{"s1":{"session_id":"s1","status":"done","ts":200,"tmux_socket":"/x","tmux_session":"a","tmux_pane":"%1"}}}`
	os.WriteFile(path, []byte(doc), 0o600)
	got, err := clearAttention([]byte(`{"id":"s1","ts":200,"status":"done"}`))
	if err != nil {
		t.Fatal(err)
	}
	if m := got.(map[string]any); m["skipped"] != "changed" {
		t.Fatalf("want skipped, got %v", m)
	}
	// no forget= line at all (an old script): an error, never a silent ok
	os.WriteFile(filepath.Join(scripts, "attention-jump.sh"), []byte("true\n"), 0o700)
	if _, err := clearAttention([]byte(`{"id":"s1","ts":200,"status":"done"}`)); err == nil {
		t.Fatal("want an error when the script reports no outcome")
	}
}

func TestForgetOutcome(t *testing.T) {
	for out, want := range map[string]string{
		"forget=removed\n": "removed",
		"noise\nforget=skipped current_ts=none state=/x\n": "skipped",
		"forget=failed": "failed",
		"":              "unknown",
	} {
		if got, _ := forgetOutcome(out); got != want {
			t.Fatalf("%q: got %s want %s", out, got, want)
		}
	}
}
