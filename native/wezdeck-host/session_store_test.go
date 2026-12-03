package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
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
	if sid != "c1" {
		t.Fatalf("session named after its first chat: %s", sid)
	}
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
	recent := []attention.Recent{
		{Entry: attention.Entry{SessionID: "023a0e62", TmuxSocket: paneA.Socket, TmuxSession: paneA.TmuxSession, TmuxPane: "%73"},
			ArchivedTS: 100, ClearedTo: "ed19c73e"},
		{Entry: attention.Entry{SessionID: "older", TmuxSocket: paneA.Socket, TmuxPane: "%10"}, ArchivedTS: 50},
		{Entry: attention.Entry{SessionID: "to-pending", TmuxPane: "%11"}, ArchivedTS: 60,
			ClearedTo: "pending-00000000-0000-4000-8000-000000000001"},
	}
	s := migrateSessionStore(recent, 200)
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
	// Live binding after migration: ed19c73e in %73 is already bound.
	if res := bindChat(s, chatObservation{AgentID: "ed19c73e", Family: "claude", Prev: "023a0e62", Pane: paneA}, 300); res.Session != sid || res.Outcome != "" {
		t.Fatalf("live bind after migration: %+v", res)
	}
}

func TestBindLiveChatsPersistsOnlyOnChange(t *testing.T) {
	path := useTempSessionStore(t)
	obs := []chatObservation{{AgentID: "c1", Family: "claude", Pane: paneA, Worktree: "/wt/a"}}
	sid := bindLiveChats(obs).ByAgent["c1"]
	if sid == "" {
		t.Fatal("not bound")
	}
	stat := func() string {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		return info.ModTime().String()
	}
	before := stat()
	time.Sleep(20 * time.Millisecond)
	if again := bindLiveChats(obs); again.ByAgent["c1"] != sid || stat() != before {
		t.Fatal("unchanged poll rewrote or rebound")
	}
	// /new: the pane now runs c2 only
	obs = []chatObservation{{AgentID: "c2", Prev: "c1", Pane: paneA, Worktree: "/wt/a"}}
	if got := bindLiveChats(obs); got.ByAgent["c2"] != sid {
		t.Fatalf("/new left the session: %v", got.ByAgent)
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

// Version-1 stores used random ids; they are renamed after the first chat
// once, unless that name is taken.
func TestRekeySessionsByFirstChat(t *testing.T) {
	s := newSessionStore()
	s.Version = 1
	s.Sessions["s_random1"] = &wdSession{ID: "s_random1", Chats: []wdChat{{AgentID: "023a0e62"}, {AgentID: "ed19c73e"}}}
	s.Sessions["s_random2"] = &wdSession{ID: "s_random2", Chats: []wdChat{{AgentID: "taken"}}}
	s.Sessions["taken"] = &wdSession{ID: "taken", Chats: []wdChat{{AgentID: "other"}}}
	s.ByAgent = map[string]string{"023a0e62": "s_random1", "ed19c73e": "s_random1", "taken": "s_random2", "other": "taken"}
	rekeySessionsByFirstChat(s)
	if ws := s.Sessions["023a0e62"]; ws == nil || ws.ID != "023a0e62" || s.ByAgent["ed19c73e"] != "023a0e62" {
		t.Fatalf("not renamed: %v", s.ByAgent)
	}
	if s.Sessions["s_random1"] != nil || s.Sessions["s_random2"] == nil || s.ByAgent["taken"] != "s_random2" {
		t.Fatalf("collision handling: %v", s.ByAgent)
	}
}

// /resume of an earlier chat in the pane makes it current again; history
// keeps its order, and the next new chat is current as the newest.
func TestBindChatResumedEarlierChatIsCurrent(t *testing.T) {
	s := newSessionStore()
	sid := bindChat(s, chatObservation{AgentID: "a", Pane: paneA, Worktree: "/wt/a"}, 1).Session
	bindChat(s, chatObservation{AgentID: "b", Prev: "a", Pane: paneA, Worktree: "/wt/a"}, 2)
	if res := bindChat(s, chatObservation{AgentID: "a", Pane: paneA, Worktree: "/wt/a"}, 3); res.Outcome != "resumed" {
		t.Fatalf("resume: %+v", res)
	}
	ws := s.Sessions[sid]
	if ws.current().AgentID != "a" || ws.Chats[0].AgentID != "a" || ws.Chats[1].AgentID != "b" {
		t.Fatalf("current %s chats %+v", ws.current().AgentID, ws.Chats)
	}
	if res := bindChat(s, chatObservation{AgentID: "a", Pane: paneA, Worktree: "/wt/a"}, 4); res.Outcome != "" {
		t.Fatalf("steady: %+v", res)
	}
	bindChat(s, chatObservation{AgentID: "c", Prev: "a", Pane: paneA, Worktree: "/wt/a"}, 5)
	if ws.current().AgentID != "c" || ws.Current != "" {
		t.Fatalf("new chat not current: %s %q", ws.current().AgentID, ws.Current)
	}
	// A saved-history lookup (no pane) never moves the current chat.
	if res := bindChat(s, chatObservation{AgentID: "a"}, 6); res.Outcome != "" || ws.current().AgentID != "c" {
		t.Fatalf("paneless lookup moved current: %+v", res)
	}
}

// A session's current chat answering replaced_by: the replacement joins the
// session (callWithSession retries on it) unless another session owns it.
func TestBindReplacementJoinsTheSession(t *testing.T) {
	useTempSessionStore(t)
	bindLiveChats([]chatObservation{{AgentID: "p1", Pane: paneA, Worktree: "/wt/a"}})
	bindLiveChats([]chatObservation{{AgentID: "other", Pane: paneB, Worktree: "/wt/b"}})
	if !bindReplacement("p1", "real") {
		t.Fatal("replacement not bound")
	}
	s := currentSessionStore()
	if s.ByAgent["real"] != "p1" || s.Sessions["p1"].current().AgentID != "real" {
		t.Fatalf("by_agent %v", s.ByAgent)
	}
	if bindReplacement("p1", "real") || bindReplacement("p1", "other") {
		t.Fatal("bound the current chat again or stole another session's chat")
	}
	if got := replacedByOf(map[string]any{"replaced_by": "x"}); got != "x" || replacedByOf(nil) != "" {
		t.Fatalf("replacedByOf %q", got)
	}
}

// One session, one live chat: a pane cleared while its chat runs on in
// another pane starts a session of its own.
func TestBindChatOccupiedSessionStartsAnother(t *testing.T) {
	s := newSessionStore()
	sid := bindChat(s, chatObservation{AgentID: "old", Pane: paneA, Worktree: "/wt/a"}, 1).Session
	live := map[string]bool{"old": true, "fresh": true}
	for _, o := range []chatObservation{
		{AgentID: "fresh", Prev: "old", Pane: paneA, Worktree: "/wt/a"},
		{AgentID: "old", Pane: paneB, Worktree: "/wt/a"},
	} {
		bindChatLive(s, o, 2, live)
	}
	if s.ByAgent["fresh"] == sid || s.ByAgent["old"] != sid {
		t.Fatalf("by_agent %v", s.ByAgent)
	}
	if s.Sessions[sid].Pane != paneB || s.Sessions[s.ByAgent["fresh"]].Pane != paneA {
		t.Fatalf("panes: %+v / %+v", s.Sessions[sid].Pane, s.Sessions[s.ByAgent["fresh"]].Pane)
	}
	// The ordinary /new (old chat no longer running) still appends.
	bindChatLive(s, chatObservation{AgentID: "next", Prev: "fresh", Pane: paneA, Worktree: "/wt/a"}, 3, map[string]bool{"next": true, "old": true})
	if s.ByAgent["next"] != s.ByAgent["fresh"] {
		t.Fatalf("/new left the session: %v", s.ByAgent)
	}
}

// A migrated chain whose chats both run is split: the earlier keeps the
// session (and its pin), the later starts its own on its pane.
func TestSplitLiveCollisions(t *testing.T) {
	s := migrateSessionStore([]attention.Recent{{Entry: attention.Entry{SessionID: "old", TmuxPane: "%1"}, ArchivedTS: 1, ClearedTo: "fresh"}}, 1)
	sid := s.ByAgent["old"]
	s.Sessions[sid].PinnedAt = 9
	obs := []chatObservation{{AgentID: "fresh", Pane: paneA}, {AgentID: "old", Pane: paneB}}
	if !splitLiveCollisions(s, obs, 2) {
		t.Fatal("no split")
	}
	if s.ByAgent["fresh"] == sid || s.Sessions[sid].PinnedAt != 9 || len(s.Sessions[sid].Chats) != 1 {
		t.Fatalf("by_agent %v chats %+v", s.ByAgent, s.Sessions[sid].Chats)
	}
	if ws := s.Sessions[s.ByAgent["fresh"]]; ws == nil || ws.Pane != paneA || ws.Chats[0].Reason != "split" {
		t.Fatalf("split session %+v", ws)
	}
	if splitLiveCollisions(s, obs, 3) {
		t.Fatal("split twice")
	}
}

func TestChatPermissionRecordedOnce(t *testing.T) {
	s := newSessionStore()
	pane := wdPane{Socket: "/s", TmuxSession: "t", Pane: "%1"}
	o := chatObservation{AgentID: "11111111-1111-1111-1111-111111111111", Family: "claude", Pane: pane, Permission: "auto"}
	bindChat(s, o, 1)
	if allBound(s, []chatObservation{o}) {
		t.Fatal("a chat without its permission must not count as bound")
	}
	if !recordChatPermission(s, o) {
		t.Fatal("permission not recorded")
	}
	if !allBound(s, []chatObservation{o}) {
		t.Fatal("recorded chat should be bound")
	}
	// resumed later under other defaults: the first mode stays
	o.Permission = "full-access"
	if recordChatPermission(s, o) {
		t.Fatal("a later mode overwrote the recorded one")
	}
	if got := s.Sessions[s.ByAgent[o.AgentID]].chat(o.AgentID).Permission; got != "auto" {
		t.Fatalf("permission = %q", got)
	}
	body, err := json.Marshal(s)
	if err != nil || !strings.Contains(string(body), `"permission":"auto"`) {
		t.Fatalf("permission not persisted: %s %v", body, err)
	}
}

// The pane snapshot reads every field of its tmux format: the last ones
// (debug-unavailable, permission) were once cut short by a SplitN limit.
func TestPaneSnapshotReadsTrailingFields(t *testing.T) {
	_, socket, pane, _ := restartFixture(t)
	for _, args := range [][]string{
		{"set-option", "-p", "-t", pane, "@wezdeck_debug_unavailable", "1"},
		{"set-option", "-p", "-t", pane, "@wezdeck_agent_permission_profile", "full-access"},
	} {
		if out, err := tmux.Command(socket, args...).CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
	}
	snap := snapshotTmuxPanes(map[string]bool{socket: true})[socket+"|"+pane]
	if !snap.debugUnavailable || snap.permission != "full-access" {
		t.Fatalf("snapshot = debugUnavailable %t permission %q", snap.debugUnavailable, snap.permission)
	}
}
