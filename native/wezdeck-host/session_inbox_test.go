package main

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// The inbox as mail: a finished turn stays (read or not) until archived; a
// new turn of yours supersedes it; a snooze hides it until due or until the
// next event; a star keeps it.
func TestInboxView(t *testing.T) {
	const now = 1_000_000
	done := attention.Entry{Status: "done", TS: 900_000}
	cases := []struct {
		name string
		rec  wdInbox
		e    attention.Entry
		want inboxCard
	}{
		{"unread finished turn", wdInbox{EventAt: 900_000}, done,
			inboxCard{In: true, Unread: true, EventAt: 900_000}},
		{"read stays in", wdInbox{EventAt: 900_000, ReadAt: 950_000}, done,
			inboxCard{In: true, EventAt: 900_000}},
		{"archived leaves", wdInbox{EventAt: 900_000, ArchivedAt: 950_000}, done,
			inboxCard{EventAt: 900_000, HandledAt: 950_000}},
		{"a newer event after archive returns", wdInbox{EventAt: 960_000, ArchivedAt: 950_000}, done,
			inboxCard{In: true, Unread: true, EventAt: 960_000, HandledAt: 950_000}},
		{"your new turn supersedes it", wdInbox{EventAt: 900_000},
			attention.Entry{Status: "running", TurnStarted: 950_000},
			inboxCard{EventAt: 900_000}},
		{"snoozed: out until then", wdInbox{EventAt: 900_000, SnoozedAt: 950_000, SnoozeUntil: 2_000_000}, done,
			inboxCard{SnoozeUntil: 2_000_000, EventAt: 900_000, HandledAt: 950_000}},
		{"a newer event ends the snooze", wdInbox{EventAt: 970_000, SnoozedAt: 950_000, SnoozeUntil: 2_000_000}, done,
			inboxCard{In: true, Unread: true, EventAt: 970_000, HandledAt: 950_000}},
		{"due snooze returns, unread", wdInbox{EventAt: 900_000, ReadAt: 920_000, ArchivedAt: 930_000, SnoozedAt: 930_000, SnoozeUntil: 990_000}, done,
			inboxCard{In: true, Unread: true, Due: true, EventAt: 900_000, HandledAt: 930_000}},
		{"starred stays while running", wdInbox{EventAt: 900_000, ArchivedAt: 950_000, Starred: true},
			attention.Entry{Status: "running", TurnStarted: 960_000},
			inboxCard{In: true, Starred: true, EventAt: 900_000, HandledAt: 950_000}},
		{"a placement shows, snoozed too", wdInbox{EventAt: 900_000, SnoozedAt: 950_000, SnoozeUntil: 2_000_000, SortAt: 940_000.5, SortBase: 950_000}, done,
			inboxCard{SnoozeUntil: 2_000_000, EventAt: 900_000, HandledAt: 950_000, SortAt: 940_000.5, SortBase: 950_000}},
	}
	for _, c := range cases {
		if got := inboxView(c.rec, c.e, true, now); got != c.want {
			t.Errorf("%s: got %+v want %+v", c.name, got, c.want)
		}
	}
}

func TestInboxEventAt(t *testing.T) {
	if inboxEventAt(attention.Entry{Status: "running", TS: 5}) != 0 ||
		inboxEventAt(attention.Entry{Status: "waiting", TS: 5}) != 5 ||
		inboxEventAt(attention.Entry{Status: "done", TS: 6, RestartPending: true}) != 0 {
		t.Fatal("events: waiting / done only, never a pending restart")
	}
	if inboxEventAt(attention.Entry{Status: "done", Reason: "shutdown", TS: 7}) != 0 ||
		inboxEventAt(attention.Entry{Status: "done", Reason: "stop", TS: 7}) != 7 {
		t.Fatal("an agent's exit (reason=shutdown) is no finished turn")
	}
}

// Records written before shutdowns were told apart: a shutdown's own stamp
// is dropped; an older real event stays.
func TestInboxViewDropsRecordedShutdown(t *testing.T) {
	shutdown := attention.Entry{Status: "done", Reason: "shutdown", TS: 900_000}
	if got := inboxView(wdInbox{EventAt: 900_000}, shutdown, true, 1_000_000); got.In || got.Unread || got.EventAt != 0 {
		t.Fatalf("a recorded shutdown must leave the inbox: %+v", got)
	}
	if got := inboxView(wdInbox{EventAt: 800_000}, shutdown, true, 1_000_000); !got.In || !got.Unread || got.EventAt != 800_000 {
		t.Fatalf("the real turn before the sleep stays: %+v", got)
	}
	if got := inboxView(wdInbox{EventAt: 900_000, Starred: true}, shutdown, true, 1_000_000); !got.In || got.Unread {
		t.Fatalf("a star still keeps it: %+v", got)
	}
}

// Each op lands on the session record; archive also ends a snooze and a star.
func TestWriteSessionInbox(t *testing.T) {
	t.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(t.TempDir(), "sessions.json"))
	const id = "11111111-2222-3333-4444-555555555555"
	if _, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		bindChat(s, chatObservation{AgentID: id}, now)
		return true
	}); err != nil {
		t.Fatal(err)
	}
	rec := func() wdInbox {
		s, _ := updateSessionStore(func(*sessionStore, int64) bool { return false })
		ws := s.Sessions[s.ByAgent[id]]
		if ws.Inbox == nil {
			return wdInbox{}
		}
		return *ws.Inbox
	}
	call := func(args string) error {
		_, err := writeSessionInbox(json.RawMessage(args))
		return err
	}
	if err := call(`{"id":"` + id + `","op":"star"}`); err != nil || !rec().Starred {
		t.Fatalf("star: %v %+v", err, rec())
	}
	if err := call(`{"ids":["` + id + `"],"op":"snooze","until":1}`); err == nil {
		t.Fatal("a snooze in the past must be refused")
	}
	if err := call(`{"id":"` + id + `","op":"read"}`); err != nil || rec().ReadAt == 0 {
		t.Fatalf("read: %v %+v", err, rec())
	}
	if err := call(`{"id":"` + id + `","op":"archive"}`); err != nil || rec().ArchivedAt == 0 || rec().Starred {
		t.Fatalf("archive: %v %+v", err, rec())
	}
	if err := call(`{"id":"` + id + `","op":"place","at":1500.5,"base":1000}`); err != nil || rec().SortAt != 1500.5 || rec().SortBase != 1000 {
		t.Fatalf("place: %v %+v", err, rec())
	}
	if err := call(`{"id":"` + id + `","op":"place","at":0,"base":1000}`); err == nil {
		t.Fatal("a placement without a time must be refused")
	}
	if err := call(`{"id":"` + id + `","op":"unplace"}`); err != nil || rec().SortAt != 0 || rec().SortBase != 0 {
		t.Fatalf("unplace: %v %+v", err, rec())
	}
	if err := call(`{"id":"` + id + `","op":"place","at":2,"base":1}`); err != nil {
		t.Fatal(err)
	}
	if err := call(`{"id":"` + id + `","op":"archive"}`); err != nil || rec().SortAt != 0 {
		t.Fatalf("archive keeps a placement: %v %+v", err, rec())
	}
	if err := call(`{"id":"` + id + `","op":"bogus"}`); err == nil {
		t.Fatal("unknown op accepted")
	}
	if err := call(`{"id":"99999999-2222-3333-4444-555555555555","op":"read"}`); err == nil {
		t.Fatal("an unknown session must fail")
	}
}

// A read finished turn reads as idle (no unread dot, no 已完成 badge); one
// that finished again after the read stays done.
func TestReadDoneAsIdle(t *testing.T) {
	done := func(ts int64) attention.Entry { return attention.Entry{Status: "done", TS: ts} }
	c := sessionCard{Status: "done", TS: 100, TurnFailed: true}
	readDoneAsIdle(&c, wdInbox{EventAt: 100, ReadAt: 150}, done(100))
	if c.Status != "idle" || c.TurnFailed {
		t.Fatalf("read: %+v", c)
	}
	c = sessionCard{Status: "done", TS: 200}
	readDoneAsIdle(&c, wdInbox{EventAt: 200, ReadAt: 150}, done(200))
	if c.Status != "done" {
		t.Fatalf("unread: %+v", c)
	}
	// codex writes its transcript's last line a few ms after the done hook:
	// the card's ts (the transcript turn) is later than the event, and the
	// read turn kept its done dot for good (2026-12-10)
	c = sessionCard{Status: "done", TS: 105}
	readDoneAsIdle(&c, wdInbox{EventAt: 100, ReadAt: 150}, done(100))
	if c.Status != "idle" {
		t.Fatalf("transcript later than the event: %+v", c)
	}
	// handled (处理完) without opening it is seen too
	c = sessionCard{Status: "done", TS: 100}
	readDoneAsIdle(&c, wdInbox{EventAt: 100, ArchivedAt: 120}, done(100))
	if c.Status != "idle" {
		t.Fatalf("handled: %+v", c)
	}
	// a turn that finished after the read, not yet recorded on the session
	c = sessionCard{Status: "done", TS: 300}
	readDoneAsIdle(&c, wdInbox{EventAt: 100, ReadAt: 150}, done(300))
	if c.Status != "done" {
		t.Fatalf("newer event: %+v", c)
	}
}
