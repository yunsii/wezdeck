package attention

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAttentionFileCacheAvoidsRepeatedGlob(t *testing.T) {
	t.Setenv("WEZDECK_ATTENTION_FILE", "")
	pathMu.Lock()
	origCached, origChecked, origGlob := pathCached, pathChecked, globFunc
	pathCached = ""
	pathChecked = time.Time{}
	calls := 0
	globFunc = func(pattern string) ([]string, error) {
		calls++
		return []string{"/mnt/c/Users/test/AppData/Local/wezterm-runtime/state/agent-attention/attention.json"}, nil
	}
	pathMu.Unlock()
	defer func() {
		pathMu.Lock()
		pathCached = origCached
		pathChecked = origChecked
		globFunc = origGlob
		pathMu.Unlock()
	}()

	for i := 0; i < 50; i++ {
		got := File()
		if !strings.HasSuffix(got, "/attention.json") {
			t.Fatalf("unexpected File: %q", got)
		}
	}
	if calls != 1 {
		t.Fatalf("expected defaultFile to glob once within TTL, got %d calls", calls)
	}
}

// Read: live entries by id and the archived rows, from WEZDECK_ATTENTION_FILE
func TestRead(t *testing.T) {
	path := filepath.Join(t.TempDir(), "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", path)
	doc := `{"entries":{"s1":{"session_id":"s1","status":"running","running_kind":"background","bg":{"tasks":[{"id":"b1"}]}}},
		"recent":[{"session_id":"s0","last_status":"done","archived_ts":5,"cleared_to":"s1"}]}`
	if err := os.WriteFile(path, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
	entries, recent, err := Read()
	if err != nil {
		t.Fatal(err)
	}
	e := entries["s1"]
	if e.Busy() || len(e.Bg.Tasks) != 1 || e.Bg.Tasks[0].ID != "b1" {
		t.Fatalf("entry %+v", e)
	}
	if len(recent) != 1 || recent[0].SessionID != "s0" || recent[0].ArchivedTS != 5 || recent[0].ClearedTo != "s1" {
		t.Fatalf("recent %+v", recent)
	}
	e.Status, e.RunningKind = "running", ""
	if !e.Busy() {
		t.Fatal("a running turn is busy")
	}
	if !SessionIDPattern.MatchString("01a2:b_c-d.e") || SessionIDPattern.MatchString("a/b") {
		t.Fatal("session id pattern")
	}
}

// ScriptEnv: a shell child writes the file File() reads. In live mode it is
// the path the host resolved, not the shell's own guess (which fell back to
// the WSL-local file under systemd, 2026-12-03), and the shared WSL lock stays.
func TestScriptEnvNamesTheFileTheHostReads(t *testing.T) {
	t.Setenv("WEZDECK_ATTENTION_FILE", "")
	pathMu.Lock()
	origCached, origChecked, origGlob := pathCached, pathChecked, globFunc
	pathCached, pathChecked = "", time.Time{}
	live := "/mnt/c/Users/test/AppData/Local/wezterm-runtime/state/agent-attention/attention.json"
	globFunc = func(string) ([]string, error) { return []string{live}, nil }
	pathMu.Unlock()
	defer func() {
		pathMu.Lock()
		pathCached, pathChecked, globFunc = origCached, origChecked, origGlob
		pathMu.Unlock()
	}()

	env := ScriptEnv([]string{"A=1"})
	if got := lastEnv(env, "WEZDECK_ATTENTION_STATE_PATH"); got != live || got != File() {
		t.Fatalf("live state path = %q, want %q", got, live)
	}
	if got := lastEnv(env, "WEZTERM_ATTENTION_LOCK_FILE"); got != "" {
		t.Fatalf("live mode must keep the shared lock, got %q", got)
	}

	fixture := filepath.Join(t.TempDir(), "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", fixture)
	env = ScriptEnv(nil)
	if lastEnv(env, "WEZDECK_ATTENTION_STATE_PATH") != fixture || lastEnv(env, "WEZTERM_ATTENTION_LOCK_FILE") != fixture+".lock" {
		t.Fatalf("fixture env = %v", env)
	}
}

func lastEnv(env []string, key string) string {
	got := ""
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, key+"="); ok {
			got = v
		}
	}
	return got
}
