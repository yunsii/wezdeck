package main

// 收件箱 as mail (docs/web-pwa.md "Session views"): a session enters when its
// agent wants you — a question, a finished or failed turn — and stays, read
// or not, until you mark it handled (archive), snooze it, or a new turn of
// yours supersedes it. It used to be derived from live state alone: a turn
// you had looked at (the seen-ack cleared its `done`) left the inbox at once
// and could only be found again under 全部 (2026-12-09). The record lives on
// the WezDeck session (sessions.json), so every device and every reload
// agree.

import (
	"encoding/json"
	"errors"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// wdInbox: a session's inbox record (unix ms).
type wdInbox struct {
	// the newest question / finished / failed turn seen on the session
	EventAt    int64 `json:"event_at,omitempty"`
	ReadAt     int64 `json:"read_at,omitempty"`
	ArchivedAt int64 `json:"archived_at,omitempty"`
	// snoozed at SnoozedAt until SnoozeUntil; a newer event ends it early
	SnoozedAt   int64 `json:"snoozed_at,omitempty"`
	SnoozeUntil int64 `json:"snooze_until,omitempty"`
	Starred     bool  `json:"starred,omitempty"`
	// a hand placement in the list (拖动排序): sort at SortAt while the row's
	// own sort time is still SortBase. The page checks the base, so any new
	// event, turn or 处理完 ends it without a write; float so a row dropped
	// between two a millisecond apart still lands between them
	SortAt   float64 `json:"sort_at,omitempty"`
	SortBase int64   `json:"sort_base,omitempty"`
}

// inboxCard: a list row's inbox state, derived from the record and the
// session's live state.
type inboxCard struct {
	In          bool  `json:"in"`
	Unread      bool  `json:"unread,omitempty"`
	Starred     bool  `json:"starred,omitempty"`
	Due         bool  `json:"due,omitempty"`          // a snooze came due
	SnoozeUntil int64 `json:"snooze_until,omitempty"` // still snoozed until then
	EventAt     int64 `json:"event_at,omitempty"`
	// when you last put it away (处理完 / 稍后): the list's 已处理 order
	HandledAt int64   `json:"handled_at,omitempty"`
	SortAt    float64 `json:"sort_at,omitempty"`
	SortBase  int64   `json:"sort_base,omitempty"`
}

const maxSnooze = 90 * 24 * time.Hour

// inboxEventAt: when this live entry last wanted you (0 = it does not).
func inboxEventAt(e attention.Entry) int64 {
	if e.RestartPending {
		return 0
	}
	if e.Status == "waiting" || turnDone(e) {
		return e.TS
	}
	return 0
}

// agentShutdown: the done an agent's exit hook writes (grok reports
// reason=shutdown when its process ends). Dormancy and restarts end the
// process; that is no finished turn, so it neither wants you nor reorders
// the list (2026-12-12: two grok sessions put to sleep jumped to the top
// as unread at 16:30).
func agentShutdown(e attention.Entry) bool {
	return e.Status == "done" && e.Reason == "shutdown"
}

func turnDone(e attention.Entry) bool { return e.Status == "done" && !agentShutdown(e) }

// inboxView derives a row's inbox state at `now`.
func inboxView(rec wdInbox, e attention.Entry, live bool, now int64) inboxCard {
	if live && agentShutdown(e) && rec.EventAt == e.TS {
		rec.EventAt = 0 // recorded before shutdowns were told apart
	}
	// a turn you started after the event supersedes it: the session is in
	// 进行中 now, and returns here when that turn wants you again
	superseded := live && e.Status == "running" && e.TurnStarted > rec.EventAt
	eventIn := rec.EventAt > 0 && rec.EventAt > rec.ArchivedAt && !superseded
	snoozed := rec.SnoozeUntil > now && rec.EventAt <= rec.SnoozedAt
	due := rec.SnoozeUntil > 0 && rec.SnoozeUntil <= now && rec.SnoozeUntil > rec.ArchivedAt
	card := inboxCard{
		Starred:   rec.Starred,
		EventAt:   rec.EventAt,
		HandledAt: max(rec.ArchivedAt, rec.SnoozedAt),
		SortAt:    rec.SortAt,
		SortBase:  rec.SortBase,
	}
	if snoozed {
		card.SnoozeUntil = rec.SnoozeUntil
		return card
	}
	card.In = eventIn || due || rec.Starred
	card.Due = due
	card.Unread = (eventIn && rec.EventAt > rec.ReadAt) || (due && rec.SnoozeUntil > rec.ReadAt)
	return card
}

// recordInboxEvents notes each live entry's newest event on its session and
// fills every card's inbox state. The common poll finds nothing new and
// takes no lock.
func recordInboxEvents(cards []sessionCard, entries map[string]attention.Entry, store *sessionStore) {
	now := time.Now().UnixMilli()
	fresh := map[string]int64{}
	for _, c := range cards {
		e, live := entries[c.ID]
		if !live {
			continue
		}
		at := inboxEventAt(e)
		ws := store.Sessions[store.ByAgent[c.ID]]
		if at > 0 && ws != nil && (ws.Inbox == nil || at > ws.Inbox.EventAt) {
			fresh[c.ID] = at
		}
	}
	if len(fresh) > 0 {
		if s, err := updateSessionStore(func(s *sessionStore, _ int64) bool {
			changed := false
			for id, at := range fresh {
				ws := s.Sessions[s.ByAgent[id]]
				if ws == nil {
					continue
				}
				if ws.Inbox == nil {
					ws.Inbox = &wdInbox{}
				}
				if at > ws.Inbox.EventAt {
					ws.Inbox.EventAt = at
					// a new event re-sorts the row: the placement is spent
					ws.Inbox.SortAt, ws.Inbox.SortBase = 0, 0
					changed = true
				}
			}
			return changed
		}); err == nil && s != nil {
			store = s
		} else if err != nil {
			hostlog.Logf("session_inbox", "outcome=record_failed err=%q", err)
		}
	}
	for i := range cards {
		ws := store.Sessions[store.ByAgent[cards[i].ID]]
		if ws == nil || cards[i].TicketID != "" {
			continue
		}
		var rec wdInbox
		if ws.Inbox != nil {
			rec = *ws.Inbox
		}
		e, live := entries[cards[i].ID]
		view := inboxView(rec, e, live, now)
		cards[i].Inbox = &view
		readDoneAsIdle(&cards[i], rec, e)
	}
}

// readDoneAsIdle: a finished turn you have read (or handled) shows as idle,
// as it did when the page's seen-ack cleared the attention entry — `done`
// keeps meaning finished and not yet seen for every reader (badges, jumps,
// the row's dot). The entry itself stays until the next turn. The event's
// own time decides, not the card's: a transcript's last line lands a few ms
// after the done hook (codex), which kept a read turn done for good.
func readDoneAsIdle(card *sessionCard, rec wdInbox, e attention.Entry) {
	at := max(rec.EventAt, inboxEventAt(e))
	if card.Status == "done" && at > 0 && max(rec.ReadAt, rec.ArchivedAt) >= at {
		card.Status = "idle"
		card.TurnFailed = false
	}
}

// writeSessionInbox: `session.inbox` {ids, op, until?} — read, archive
// (处理完), snooze (until, unix ms; 0 clears), star, unstar; place {at, base}
// (拖动排序: sort at `at` while the row's sort time stays `base`), unplace.
func writeSessionInbox(args json.RawMessage) (any, error) {
	var in struct {
		ID    string   `json:"id"`
		IDs   []string `json:"ids"`
		Op    string   `json:"op"`
		Until int64    `json:"until"`
		At    float64  `json:"at"`
		Base  int64    `json:"base"`
		// with archive on one session: recycle its checkout (session_inbox_recycle.go)
		Recycle bool `json:"recycle"`
	}
	if json.Unmarshal(args, &in) != nil {
		return nil, errors.New("session.inbox: bad arguments")
	}
	ids := in.IDs
	if in.ID != "" {
		ids = append(ids, in.ID)
	}
	if len(ids) == 0 || len(ids) > 200 {
		return nil, errors.New("session.inbox: bad arguments")
	}
	for _, id := range ids {
		if !attention.SessionIDPattern.MatchString(id) {
			return nil, errors.New("session.inbox: bad session id")
		}
	}
	now := time.Now().UnixMilli()
	switch in.Op {
	case "read", "archive", "star", "unstar", "unplace":
	case "place":
		if in.At <= 0 || in.Base <= 0 {
			return nil, errors.New("session.inbox: bad placement")
		}
	case "keep":
		// 保留: cancel a pending recycle; the inbox record is unchanged
		kept := 0
		for _, id := range ids {
			if cancelInboxRecycle(id) {
				kept++
			}
		}
		return map[string]any{"ok": true, "kept": kept}, nil
	case "snooze":
		if in.Until != 0 && (in.Until <= now || in.Until > now+maxSnooze.Milliseconds()) {
			return nil, errors.New("session.inbox: snooze time out of range")
		}
	default:
		return nil, errors.New("session.inbox: unknown op")
	}
	updated := 0
	_, err := updateSessionStore(func(s *sessionStore, _ int64) bool {
		for _, id := range ids {
			ws := s.Sessions[s.ByAgent[id]]
			if ws == nil {
				continue
			}
			if ws.Inbox == nil {
				ws.Inbox = &wdInbox{}
			}
			if in.Op == "place" {
				ws.Inbox.SortAt, ws.Inbox.SortBase = in.At, in.Base
			} else {
				applyInboxOp(ws.Inbox, in.Op, in.Until, now)
			}
			updated++
		}
		return updated > 0
	})
	if err != nil {
		return nil, err
	}
	hostlog.Logf("session_inbox", "outcome=updated op=%s n=%d", in.Op, updated)
	if updated == 0 {
		return nil, errors.New("session.inbox: session is no longer in the list")
	}
	reply := map[string]any{"ok": true, "updated": updated}
	if in.Op == "archive" && in.Recycle && len(ids) == 1 {
		reply["recycle"] = scheduleInboxRecycle(ids[0], now)
	}
	return reply, nil
}

func applyInboxOp(rec *wdInbox, op string, until, now int64) {
	switch op {
	case "read":
		rec.ReadAt = now
	case "archive":
		rec.ArchivedAt = now
		rec.SnoozedAt, rec.SnoozeUntil = 0, 0
		rec.Starred = false
		rec.SortAt, rec.SortBase = 0, 0
	case "snooze":
		rec.SnoozedAt, rec.SnoozeUntil = now, until
		rec.SortAt, rec.SortBase = 0, 0
		if until == 0 {
			rec.SnoozedAt = 0
		}
	case "star":
		rec.Starred = true
	case "unstar":
		rec.Starred = false
	case "unplace":
		rec.SortAt, rec.SortBase = 0, 0
	}
}
