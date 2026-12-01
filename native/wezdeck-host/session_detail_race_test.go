package main

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

// A list poll binds the session's next chat while a detail call runs: the
// call resolved the previous chat and gets "not found", and the pane has
// nothing left to rebind. callWithSession must retry on the chat the store
// names now instead of handing the page the stale error (the page kept the
// old chat for ~20 s of query retries; session-restart cdp, 2026-12-01).
func TestSessionDetailRetriesWhenTheStoreMovedDuringTheCall(t *testing.T) {
	useTempSessionStore(t)
	pane := wdPane{Socket: filepath.Join(t.TempDir(), "gone"), TmuxSession: "agent", Pane: "%0"}
	bindLiveChats([]chatObservation{{AgentID: "chat-a", Family: "claude", Pane: pane, Worktree: "/w"}})
	sid := currentSessionStore().ByAgent["chat-a"]
	var asked []string
	call := func(a json.RawMessage) (any, error) {
		id := rawIDInArgs(a)
		asked = append(asked, id)
		if id == "chat-a" {
			// the concurrent list poll moves the session on mid-call
			bindLiveChats([]chatObservation{{AgentID: "chat-b", Prev: "chat-a", Pane: pane, Worktree: "/w"}})
			return nil, errors.New("session not found (ended or not tracked)")
		}
		return map[string]any{"id": id}, nil
	}
	args, _ := json.Marshal(map[string]any{"id": sid})
	res, err := callWithSession(args, call)
	if err != nil {
		t.Fatalf("want the next chat, got error %v (asked %v)", err, asked)
	}
	if got := res.(map[string]any)["id"]; got != "chat-b" {
		t.Fatalf("want chat-b, got %v (asked %v)", got, asked)
	}
}

// Nothing moved: the stale error stands (no blind retry loop).
func TestSessionDetailKeepsTheErrorWhenNothingMoved(t *testing.T) {
	useTempSessionStore(t)
	pane := wdPane{Socket: filepath.Join(t.TempDir(), "gone"), TmuxSession: "agent", Pane: "%0"}
	bindLiveChats([]chatObservation{{AgentID: "chat-a", Family: "claude", Pane: pane, Worktree: "/w"}})
	sid := currentSessionStore().ByAgent["chat-a"]
	calls := 0
	call := func(json.RawMessage) (any, error) {
		calls++
		return nil, errors.New("session not found (ended or not tracked)")
	}
	args, _ := json.Marshal(map[string]any{"id": sid})
	if _, err := callWithSession(args, call); err == nil || calls != 1 {
		t.Fatalf("want the stale error after one call, got err=%v calls=%d", err, calls)
	}
}
