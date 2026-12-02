package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// isolateHome points HOME at the test dir, keeping the Go and git settings
// that tests running `go` / `git` still need from the real one.
func isolateHome(dir string) {
	real, err := os.UserHomeDir()
	if err != nil {
		panic(err)
	}
	for _, key := range []string{"GOCACHE", "GOMODCACHE", "GOPATH"} {
		if os.Getenv(key) == "" {
			_ = os.Setenv(key, filepath.Join(real, map[string]string{
				"GOCACHE": ".cache/go-build", "GOMODCACHE": "go/pkg/mod", "GOPATH": "go",
			}[key]))
		}
	}
	if os.Getenv("GIT_CONFIG_GLOBAL") == "" {
		_ = os.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(real, ".gitconfig"))
	}
	home := filepath.Join(dir, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		panic(err)
	}
	if err := os.Setenv("HOME", home); err != nil {
		panic(err)
	}
}

func TestMain(m *testing.M) {
	if code, ok := runSharded(); ok {
		os.Exit(code)
	}
	dir, err := os.MkdirTemp("", "wezdeck-test-pins-")
	if err != nil {
		panic(err)
	}
	if err := os.Setenv("WEZDECK_SESSION_PINS", filepath.Join(dir, "pins.json")); err != nil {
		panic(err)
	}
	if err := os.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(dir, "sessions.json")); err != nil {
		panic(err)
	}
	// Test rows (fixture ids such as "older", "s1") must not land in the
	// operator's relay.log, where they read as real sessions.
	if err := os.Setenv("WEZDECK_RELAY_LOG_DIR", dir); err != nil {
		panic(err)
	}
	// Tests that list sessions must not read the operator's real tags/notes.
	if err := os.Setenv("WEZDECK_SESSION_ANNOTATIONS", filepath.Join(dir, "annotations.json")); err != nil {
		panic(err)
	}
	// Nothing a test writes may land in the operator's ~/.local/state: the
	// release verify runs these tests on the live host, and session.new tests
	// had left 408 /tmp/Test… rows in the real sent-messages.json. A test HOME
	// catches every path derived from it (os.UserHomeDir); the named files are
	// pinned too, in case a test points HOME elsewhere.
	for key, name := range map[string]string{
		"WEZDECK_SENT_MESSAGES":        "sent-messages.json",
		"WEZDECK_DEFERRED_MESSAGES":    "deferred-messages.json",
		"WEZDECK_SESSION_CATALOG_FILE": "session-catalog.json",
	} {
		if err := os.Setenv(key, filepath.Join(dir, name)); err != nil {
			panic(err)
		}
	}
	isolateHome(dir)
	fastAgentTimings()
	// the "chooser never showed" cases wait out every poll (60 × 50 ms)
	if err := os.Setenv("CODEX_CURRENT_CHECKOUT_MAX_POLLS", "16"); err != nil {
		panic(err)
	}
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

// fastAgentTimings shortens the agent-readiness waits for the whole run. The
// production values (session_new_ready.go) are sized for real TUIs that take
// seconds to paint; the fixtures here are sh / cat panes that settle at once,
// and at production pace every switch or new session cost ~5 s of sleeping
// (a 137 s package, 2026-12-02). A test that needs other values sets and
// restores them itself.
func fastAgentTimings() {
	agentReadyPollInterval = 50 * time.Millisecond
	agentTUISettleDuration = 120 * time.Millisecond
	agentStaticScreenWait = 300 * time.Millisecond
	sessionIDPollInterval = 100 * time.Millisecond
	sessionIDStubWait = 150 * time.Millisecond
	sessionNudgeFirstAfter = 500 * time.Millisecond
	sessionNudgeRetryGap = 600 * time.Millisecond
	// the late-lock fixtures (session_switch_test.go) paint their lock at 0.7 s
	codexLockWatch = time.Second
}

// useTempSessionStore gives a test its own sessions file and an empty
// attention fixture, so the first-run migration reads nothing real.
func useTempSessionStore(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	t.Setenv("WEZDECK_SESSIONS_FILE", path)
	t.Setenv("WEZDECK_SESSION_PINS", filepath.Join(dir, "pins.json"))
	t.Setenv("WEZDECK_SESSION_ANNOTATIONS", filepath.Join(dir, "annotations.json"))
	if os.Getenv("WEZDECK_ATTENTION_FILE") == "" {
		attention := filepath.Join(dir, "attention.json")
		if err := os.WriteFile(attention, []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("WEZDECK_ATTENTION_FILE", attention)
		t.Setenv("WEZDECK_SESSIONS_FILE", path)
	}
	return path
}

func TestSessionPinsLiveOnTheSession(t *testing.T) {
	useTempSessionStore(t)
	pending := "pending-00000000-0000-4000-8000-000000000001"
	bindLiveChats([]chatObservation{{AgentID: pending, Pane: paneA, Worktree: "/wt/a"}})
	at, err := setSessionPin(pending, true)
	if err != nil || at <= 0 {
		t.Fatalf("pin: at=%d err=%v", at, err)
	}
	if retry, err := setSessionPin(pending, true); err != nil || retry != at {
		t.Fatalf("repeated pin: at=%d err=%v", retry, err)
	}
	bindLiveChats([]chatObservation{{AgentID: "real", Pane: paneA, Worktree: "/wt/a"}})
	if pins := storePins(currentSessionStore()); len(pins) != 1 || pins["real"] != at {
		t.Fatalf("pending resolved: %v", pins)
	}
	if _, err := setSessionPin("real", false); err != nil {
		t.Fatal(err)
	}
	// The unpin leaves a history marker so an archived session stays listed.
	if pins := storePins(currentSessionStore()); len(pins) != 1 || pins["real"] != 0 {
		t.Fatalf("unpin: %v", pins)
	}
}

// The legacy files are folded in once, onto the session holding each id,
// and left in place for a rollback.
func TestLegacySavedStateImport(t *testing.T) {
	path := useTempSessionStore(t)
	writeJSON := func(env string, v any) {
		t.Helper()
		body, _ := json.Marshal(v)
		if err := os.WriteFile(os.Getenv(env), body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeJSON("WEZDECK_SESSION_PINS", map[string]int64{"023a0e62": 1796096568951, "unpinned": 0})
	writeJSON("WEZDECK_SESSION_ANNOTATIONS", map[string]sessionAnnotation{"tagged": {Tags: []string{"fe1"}}})
	attention := os.Getenv("WEZDECK_ATTENTION_FILE")
	if err := os.WriteFile(attention, []byte(`{"entries":{},"recent":[{"session_id":"023a0e62","tmux_pane":"%73","archived_ts":1,"cleared_to":"ed19c73e"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	s := currentSessionStore()
	if !s.LegacyImported {
		t.Fatal("not imported")
	}
	pins := storePins(s)
	if pins["ed19c73e"] != 1796096568951 || pins["unpinned"] != 0 || len(pins) != 2 {
		t.Fatalf("pins %v", pins)
	}
	if a := storeAnnotations(s); len(a["tagged"].Tags) != 1 {
		t.Fatalf("annotations %v", a)
	}
	if _, err := os.Stat(os.Getenv("WEZDECK_SESSION_PINS")); err != nil {
		t.Fatalf("legacy pins removed: %v", err)
	}
	// A second load does not import again.
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	writeJSON("WEZDECK_SESSION_PINS", map[string]int64{"other": 5})
	sessionStoreCache.store = nil
	if pins := storePins(currentSessionStore()); pins["other"] != 0 || len(pins) != 2 {
		t.Fatalf("imported twice: %v", pins)
	}
}

// Every RPC takes a WezDeck session (named after its first chat) where it
// takes an agent id.
func TestResolveWDSessionArgs(t *testing.T) {
	useTempSessionStore(t)
	bindLiveChats([]chatObservation{{AgentID: "c1", Pane: paneA, Worktree: "/wt/a"}})
	bindLiveChats([]chatObservation{{AgentID: "c2", Prev: "c1", Pane: paneA, Worktree: "/wt/a"}})
	sid := currentSessionStore().ByAgent["c2"]
	if sid != "c1" {
		t.Fatalf("session named after its first chat: %s", sid)
	}
	cases := map[string]string{
		`{"id":"c1","text":"hi"}`:      `"id":"c2"`,
		`{"session_id":"c1"}`:          `"session_id":"c2"`,
		`{"id":"c1","chat":"c1"}`:      `"id":"c1"`,
		`{"id":"c1","chat":"foreign"}`: `"id":"c2"`,
		`{"id":"c2"}`:                  `"id":"c2"`,
		`{"id":"unknown"}`:             `"id":"unknown"`,
	}
	for in, want := range cases {
		if out := string(resolveWDSessionArgs(json.RawMessage(in))); !strings.Contains(out, want) {
			t.Fatalf("%s → %s, want %s", in, out, want)
		}
	}
}
