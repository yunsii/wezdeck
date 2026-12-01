package main

import (
	"path/filepath"
	"testing"
)

var paneA = wdPane{Socket: "/tmp/tmux-1000/default", TmuxSession: "wt_a", Pane: "%73"}
var paneB = wdPane{Socket: "/tmp/tmux-1000/default", TmuxSession: "wt_b", Pane: "%80"}

// The binding table in docs/session-identity.md#binding-rule, row by row.
func TestBindChatRules(t *testing.T) {
	s := newSessionStore()
	first := bindChat(s, chatObservation{AgentID: "c1", Family: "claude", Pane: paneA, Worktree: "/wt/a"}, 1)
	if first.Outcome != "created" {
		t.Fatalf("unbound pane: %+v", first)
	}
	sid := first.Session
	steps := []struct {
		name    string
		obs     chatObservation
		outcome string
		reason  string
	}{
		{"already bound", chatObservation{AgentID: "c1", Family: "claude", Pane: paneA, Worktree: "/wt/a"}, "", ""},
		{"/new in the pane", chatObservation{AgentID: "c2", Family: "claude", Prev: "c1", Pane: paneA, Worktree: "/wt/a"}, "appended", "clear"},
		{"agent switch", chatObservation{AgentID: "k1", Family: "kimi", Pane: paneA, Worktree: "/wt/a"}, "appended", "switch"},
		{"restart to pending", chatObservation{AgentID: "pending-1", Family: "kimi", Prev: "k1", Pane: paneA, Worktree: "/wt/a"}, "appended", "clear"},
		{"pending resolved", chatObservation{AgentID: "k2", Family: "kimi", Pane: paneA, Worktree: "/wt/a"}, "renamed", "pending_resolved"},
		{"tmux renumbered the pane", chatObservation{AgentID: "k2", Family: "kimi", Pane: paneB, Worktree: "/wt/a"}, "rebound", "pane_moved"},
	}
	for _, st := range steps {
		res := bindChat(s, st.obs, 2)
		if res.Session != sid || res.Outcome != st.outcome || res.Reason != st.reason {
			t.Fatalf("%s: got %+v, want session %s %s/%s", st.name, res, sid, st.outcome, st.reason)
		}
	}
	ws := s.Sessions[sid]
	var chats []string
	for _, c := range ws.Chats {
		chats = append(chats, c.AgentID+":"+c.Reason)
	}
	if got := len(s.Sessions); got != 1 || ws.Pane != paneB {
		t.Fatalf("sessions=%d pane=%+v", got, ws.Pane)
	}
	if want := "c1:start c2:clear k1:switch k2:clear"; join(chats) != want {
		t.Fatalf("chats %q want %q", join(chats), want)
	}
	if _, ok := s.ByAgent["pending-1"]; ok {
		t.Fatal("pending id left in the index")
	}
	// A second agent pane in the same worktree is its own session, and an
	// empty tmux session name is not a move.
	other := bindChat(s, chatObservation{AgentID: "x1", Family: "codex", Pane: paneA, Worktree: "/wt/a"}, 3)
	if other.Outcome != "created" || other.Session == sid {
		t.Fatalf("second pane: %+v", other)
	}
	noName := paneA
	noName.TmuxSession = ""
	if res := bindChat(s, chatObservation{AgentID: "x1", Pane: noName}, 4); res.Outcome != "" {
		t.Fatalf("missing tmux session name moved the pane: %+v", res)
	}
}

// A pane runs one session: rebinding a chat elsewhere frees its old pane.
func TestBindChatPaneHasOneSession(t *testing.T) {
	s := newSessionStore()
	a := bindChat(s, chatObservation{AgentID: "a1", Pane: paneA, Worktree: "/wt/a"}, 1).Session
	b := bindChat(s, chatObservation{AgentID: "b1", Pane: paneB, Worktree: "/wt/a"}, 1).Session
	bindChat(s, chatObservation{AgentID: "b1", Pane: paneA, Worktree: "/wt/a"}, 2)
	if s.Sessions[a].Pane.Pane != "" || s.Sessions[b].Pane != paneA {
		t.Fatalf("a=%+v b=%+v", s.Sessions[a].Pane, s.Sessions[b].Pane)
	}
	if got := sessionBoundToPane(s, paneA, "/wt/a"); got != b {
		t.Fatalf("pane owner %s want %s", got, b)
	}
}

// The 2026-12-01 state: a pinned Claude chat cleared with /new in %73.
func TestMigrateSessionStoreFromAttention(t *testing.T) {
	recent := []recentEntry{
		{attentionEntry: attentionEntry{SessionID: "023a0e62", TmuxSocket: paneA.Socket, TmuxSession: paneA.TmuxSession, TmuxPane: "%73"},
			ArchivedTS: 100, ClearedTo: "ed19c73e"},
		{attentionEntry: attentionEntry{SessionID: "older", TmuxSocket: paneA.Socket, TmuxPane: "%10"}, ArchivedTS: 50},
		{attentionEntry: attentionEntry{SessionID: "to-pending", TmuxPane: "%11"}, ArchivedTS: 60,
			ClearedTo: "pending-00000000-0000-4000-8000-000000000001"},
	}
	s := migrateSessionStore(recent, map[string]bool{"023a0e62": true, "pinned-history": true}, 200)
	sid := s.ByAgent["023a0e62"]
	if sid == "" || s.ByAgent["ed19c73e"] != sid {
		t.Fatalf("cleared chain not one session: %v", s.ByAgent)
	}
	if n := len(s.Sessions[sid].Chats); n != 2 {
		t.Fatalf("chats=%d", n)
	}
	if s.ByAgent["older"] == sid || s.ByAgent["older"] == "" {
		t.Fatalf("unrelated pane joined: %v", s.ByAgent)
	}
	if _, ok := s.ByAgent["pending-00000000-0000-4000-8000-000000000001"]; ok {
		t.Fatal("pending target migrated")
	}
	h := s.Sessions[s.ByAgent["pinned-history"]]
	if h == nil || h.ArchivedAt != 200 {
		t.Fatalf("saved history: %+v", h)
	}
	// Live binding after migration: ed19c73e in %73 is already bound.
	if res := bindChat(s, chatObservation{AgentID: "ed19c73e", Family: "claude", Prev: "023a0e62", Pane: paneA}, 300); res.Session != sid || res.Outcome != "" {
		t.Fatalf("live bind after migration: %+v", res)
	}
}

func TestBindLiveChatsPersistsOnlyOnChange(t *testing.T) {
	t.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(t.TempDir(), "sessions.json"))
	obs := []chatObservation{{AgentID: "c1", Family: "claude", Pane: paneA, Worktree: "/wt/a"}}
	none := func() map[string]bool { return nil }
	ids := bindLiveChats(obs, nil, none)
	if ids["c1"] == "" {
		t.Fatal("not bound")
	}
	s, _ := cachedSessionStore(sessionStorePath())
	before := sessionStoreCache.mtime
	if again := bindLiveChats(obs, nil, none); again["c1"] != ids["c1"] || sessionStoreCache.mtime != before || s == nil {
		t.Fatalf("unchanged poll rewrote or rebound: %v", again)
	}
	obs = append(obs, chatObservation{AgentID: "c2", Prev: "c1", Pane: paneA, Worktree: "/wt/a"})
	if got := bindLiveChats(obs, nil, none); got["c2"] != ids["c1"] {
		t.Fatalf("/new left the session: %v", got)
	}
}

func join(xs []string) string {
	out := ""
	for i, x := range xs {
		if i > 0 {
			out += " "
		}
		out += x
	}
	return out
}
