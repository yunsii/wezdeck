package main

import (
	"encoding/json"
	"os"
	"testing"
)

// Queued messages belong to the session: /new moves them onto the next chat,
// waiting for review; one already releasing, sent or canceled stays put.
func TestDeferredMessagesFollowTheSessionsChat(t *testing.T) {
	useTempSessionStore(t)
	useTempOutbox(t)
	items := []deferredMessage{
		{ID: "q", SessionID: "c1", Text: "queued", Status: "queued", ArmedAt: 5},
		{ID: "r", SessionID: "c1", Text: "review", Status: "waiting_review"},
		{ID: "x", SessionID: "c1", Text: "releasing", Status: "releasing"},
		{ID: "s", SessionID: "c1", Text: "sent", Status: "sent"},
		{ID: "o", SessionID: "other", Text: "other session", Status: "queued"},
	}
	body, _ := json.Marshal(deferredStore{Items: items})
	if err := os.WriteFile(os.Getenv("WEZDECK_DEFERRED_MESSAGES"), body, 0600); err != nil {
		t.Fatal(err)
	}
	bindLiveChats([]chatObservation{{AgentID: "c1", Pane: paneA, Worktree: "/wt/a"}})
	bindLiveChats([]chatObservation{{AgentID: "c2", Prev: "c1", Pane: paneA, Worktree: "/wt/a"}})
	s, err := readDeferredStore()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]deferredMessage{}
	for _, item := range s.Items {
		got[item.ID] = item
	}
	// a queued message waits for review in the new chat
	if got["q"].SessionID != "c2" || got["q"].Status != "waiting_review" || got["q"].ArmedAt != 0 || got["r"].SessionID != "c2" {
		t.Fatalf("open messages did not follow: %+v", got)
	}
	// (the store may prune a sent record; one still there must not move)
	if sent, ok := got["s"]; ok && sent.SessionID != "c1" {
		t.Fatalf("sent message moved: %+v", sent)
	}
	if got["x"].SessionID != "c1" || got["o"].SessionID != "other" {
		t.Fatalf("settled or foreign messages moved: %+v", got)
	}
	// pending → real carries them again
	bindLiveChats([]chatObservation{{AgentID: "pending-00000000-0000-4000-8000-000000000009", Prev: "c2", Pane: paneA, Worktree: "/wt/a"}})
	bindLiveChats([]chatObservation{{AgentID: "real", Pane: paneA, Worktree: "/wt/a"}})
	s, _ = readDeferredStore()
	for _, item := range s.Items {
		if item.ID == "q" && item.SessionID != "real" {
			t.Fatalf("pending resolution left the message on %s", item.SessionID)
		}
	}
}

// A session's sent history spans its chats.
func TestSentListSpansTheSessionsChats(t *testing.T) {
	useTempSessionStore(t)
	useTempOutbox(t)
	bindLiveChats([]chatObservation{{AgentID: "c1", Pane: paneA, Worktree: "/wt/a"}})
	bindLiveChats([]chatObservation{{AgentID: "c2", Prev: "c1", Pane: paneA, Worktree: "/wt/a"}})
	for _, rec := range []sentRecord{
		{SessionID: "c1", Text: "first chat", Status: "confirmed"},
		{SessionID: "c2", Text: "second chat", Status: "confirmed"},
		{SessionID: "elsewhere", Text: "other", Status: "confirmed"},
	} {
		outboxRecordStart(rec)
	}
	for _, id := range []string{"c1", "c2"} {
		res, err := listSentMessages(json.RawMessage(`{"scope":"session","session":"` + id + `"}`))
		if err != nil {
			t.Fatal(err)
		}
		items := res.(map[string]any)["items"].([]sentRecord)
		if len(items) != 2 {
			t.Fatalf("session %s: %+v", id, items)
		}
	}
}

// Before the list moves them, a session's earlier-chat messages show as its
// own, not stale; a replaced id outside the session still reads stale.
func TestDeferredSnapshotTreatsSessionChatsAsCurrent(t *testing.T) {
	useTempOutbox(t)
	body, _ := json.Marshal(deferredStore{Items: []deferredMessage{
		{ID: "a", SessionID: "c1", Status: "queued"},
		{ID: "b", SessionID: "gone", Status: "queued"},
	}})
	if err := os.WriteFile(os.Getenv("WEZDECK_DEFERRED_MESSAGES"), body, 0600); err != nil {
		t.Fatal(err)
	}
	items, err := deferredSnapshotWithReplaced("c2", []string{"c1", "gone"}, map[string]bool{"c1": true, "c2": true})
	if err != nil || len(items) != 2 {
		t.Fatalf("items %+v %v", items, err)
	}
	for _, item := range items {
		if (item.ID == "a") != (item.Status == "queued") {
			t.Fatalf("status %+v", item)
		}
	}
}

// Search lists a session once, at its best-ranked chat, open when any of
// its chats runs.
func TestSearchGroupsBySession(t *testing.T) {
	s := newSessionStore()
	bindChat(s, chatObservation{AgentID: "c1", Pane: paneA, Worktree: "/wt/a"}, 1)
	bindChat(s, chatObservation{AgentID: "c2", Prev: "c1", Pane: paneA, Worktree: "/wt/a"}, 2)
	got := groupSearchBySession([]catalogSearchItem{
		{ID: "c1", Title: "best match", Score: 9},
		{ID: "solo", Title: "other session", Score: 5},
		{ID: "c2", Title: "weaker", Score: 3, Open: true},
	}, s, nil)
	if len(got) != 2 || got[0].ID != "c1" || got[0].Session != "c1" || got[0].Chats != 2 || !got[0].Open || !got[0].Earlier {
		t.Fatalf("grouped %+v", got)
	}
	if got[1].ID != "solo" || got[1].Session != "solo" || got[1].Chats != 1 || got[1].Earlier {
		t.Fatalf("unbound chat %+v", got[1])
	}
}

// A session whose running chat did not match the query is still open: the
// matched earlier chat must not be resumed into its pane.
func TestSearchSessionOpenWhenAnyChatRuns(t *testing.T) {
	s := newSessionStore()
	bindChat(s, chatObservation{AgentID: "old", Pane: paneA, Worktree: "/wt/a"}, 1)
	bindChat(s, chatObservation{AgentID: "now", Prev: "old", Pane: paneA, Worktree: "/wt/a"}, 2)
	got := groupSearchBySession([]catalogSearchItem{{ID: "old", Score: 4}}, s, map[string]bool{"now": true})
	if len(got) != 1 || !got[0].Open || !got[0].Earlier || got[0].Session != "old" {
		t.Fatalf("%+v", got)
	}
}
