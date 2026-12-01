package main

import (
	"testing"
)

// Only undelivered messages follow a cleared session; delivered ones stay
// with the conversation that received them.
func TestRebindOutboxSessionMovesOnlyUnsettled(t *testing.T) {
	useTempOutbox(t)
	for _, rec := range []sentRecord{
		{ID: "a", SessionID: "old", Text: "first", Status: "confirmed"},
		{ID: "b", SessionID: "old", Text: "late", Status: "pending"},
	} {
		outboxRecordStart(rec)
	}
	rebindOutboxSession("old", "new")
	got := map[string]string{}
	for _, rec := range loadOutboxDisk().Items {
		got[rec.Text] = rec.SessionID
	}
	if got["first"] != "old" || got["late"] != "new" {
		t.Fatalf("rebind: %v", got)
	}
}
