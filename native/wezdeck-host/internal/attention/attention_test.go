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
