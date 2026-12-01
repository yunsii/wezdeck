package main

import (
	"path/filepath"
	"testing"
)

// A pinned, tagged conversation cleared with /new in its pane: the pin and
// annotations follow the session the Web list now shows there, so the old
// transcript stops being saved history and the page follows replaced_by.
func TestClearCarriesPinAndAnnotationsToVisibleSession(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_SESSION_PINS", filepath.Join(dir, "pins.json"))
	t.Setenv("WEZDECK_SESSION_ANNOTATIONS", filepath.Join(dir, "annotations.json"))
	if _, err := setSessionPin(sessionPinsPath(), "old", true); err != nil {
		t.Fatal(err)
	}
	if err := saveSessionAnnotations(sessionAnnotationsPath(), map[string]sessionAnnotation{
		"old": {Tags: []string{"fe1"}, FollowUp: "看完回复"},
	}); err != nil {
		t.Fatal(err)
	}
	recent := []recentEntry{{attentionEntry: attentionEntry{SessionID: "old", TmuxPane: "%73"}, ClearedTo: "new"}}
	pins, annotations := sessionPinsForList(nil), sessionAnnotationsForList(nil)
	pinnedAt := pins["old"]

	// The new session is not listed yet: nothing moves.
	if carryClearedSavedState(recent, map[string]bool{}, pins, annotations) {
		t.Fatal("carried before the replacement was listed")
	}
	if !carryClearedSavedState(recent, map[string]bool{"new": true}, pins, annotations) {
		t.Fatal("expected a carry")
	}
	pins, annotations = sessionPinsForList(nil), sessionAnnotationsForList(nil)
	if pins["old"] != 0 || pins["new"] != pinnedAt {
		t.Fatalf("pins=%v", pins)
	}
	if _, ok := annotations["old"]; ok || annotations["new"].FollowUp != "看完回复" {
		t.Fatalf("annotations=%v", annotations)
	}
	if savedSessionIDs(pins, annotations)["old"] {
		t.Fatal("cleared session still saved history")
	}
	// Second poll is a no-op.
	if carryClearedSavedState(recent, map[string]bool{"new": true}, pins, annotations) {
		t.Fatal("carried twice")
	}
}

func TestClearCarrySkipsLiveAndPendingTargets(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_SESSION_PINS", filepath.Join(dir, "pins.json"))
	t.Setenv("WEZDECK_SESSION_ANNOTATIONS", filepath.Join(dir, "annotations.json"))
	if _, err := setSessionPin(sessionPinsPath(), "old", true); err != nil {
		t.Fatal(err)
	}
	pins := sessionPinsForList(nil)
	pending := "pending-00000000-0000-4000-8000-000000000001"
	cases := []struct {
		name   string
		recent []recentEntry
		live   map[string]bool
	}{
		{"old still live elsewhere", []recentEntry{{attentionEntry: attentionEntry{SessionID: "old"}, ClearedTo: "new"}}, map[string]bool{"old": true, "new": true}},
		{"pending target", []recentEntry{{attentionEntry: attentionEntry{SessionID: "old"}, ClearedTo: pending}}, map[string]bool{pending: true}},
		{"no cleared_to", []recentEntry{{attentionEntry: attentionEntry{SessionID: "old"}}}, map[string]bool{"": true}},
	}
	for _, c := range cases {
		if carryClearedSavedState(c.recent, c.live, pins, map[string]sessionAnnotation{}) {
			t.Fatalf("%s: carried", c.name)
		}
	}
}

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
