package main

// 处理完 recycles a finished session's checkout: when the inbox row is marked
// handled with `recycle:true` and its Web-generated `session-*` checkout is
// clean and already delivered, the host closes the agent and removes the
// checkout RecycleDelay later (the branch, transcript and archive marker stay,
// so session search finds it and can restore it for 30 days). Anything else —
// a workstation, uncommitted or undelivered work, another pane on the tree —
// is left alone: 处理完 then only leaves the inbox. The timer lives on the
// host so closing the page does not lose it; `op:"keep"` cancels it.

import (
	"encoding/json"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// var: tests shorten it
var inboxRecycleDelay = 10 * time.Second

var inboxRecycles = struct {
	sync.Mutex
	timers map[string]*time.Timer
}{timers: map[string]*time.Timer{}}

// recycleBlocker says why a session's checkout cannot be recycled now, or ""
// when it is clean, delivered and used by this session alone.
func recycleBlocker(id string, entry attention.Entry, repo, tree string) string {
	if entry.Status == "running" {
		return "running"
	}
	if reason := closedSessionCheckoutSafety(id, repo, tree); reason != "ready" {
		return reason
	}
	usage, err := checkoutOtherPanes(entry, tree)
	if err != nil {
		return "unverified"
	}
	if usage.blockingPane || usage.idleShell != "" {
		return "in_use"
	}
	snap, err := snapshotClosedCheckout(tree)
	if err != nil {
		return "unverified"
	}
	if snap.State != "idle" {
		if snap.State == "dirty" || snap.State == "undelivered" {
			return snap.State
		}
		return "unverified"
	}
	return ""
}

// scheduleInboxRecycle checks the checkout now (so the page can say whether it
// will go) and arms the timer when it can.
func scheduleInboxRecycle(id string, archivedAt int64) map[string]any {
	started := time.Now()
	entry, repo, tree, err := sessionGroupTarget(id)
	reason := "no_checkout"
	if err == nil {
		reason = recycleBlocker(id, entry, repo, tree)
	}
	if reason != "" {
		hostlog.Logf("session_recycle", "id=%s outcome=skipped stage=check reason=%s check_ms=%d", id, reason, time.Since(started).Milliseconds())
		return map[string]any{"pending": false, "reason": reason}
	}
	at := time.Now().Add(inboxRecycleDelay)
	inboxRecycles.Lock()
	if old := inboxRecycles.timers[id]; old != nil {
		old.Stop()
	}
	inboxRecycles.timers[id] = time.AfterFunc(inboxRecycleDelay, func() {
		inboxRecycles.Lock()
		delete(inboxRecycles.timers, id)
		inboxRecycles.Unlock()
		runInboxRecycle(id, archivedAt)
	})
	inboxRecycles.Unlock()
	hostlog.Logf("session_recycle", "id=%s outcome=pending worktree=%q check_ms=%d", id, tree, time.Since(started).Milliseconds())
	return map[string]any{"pending": true, "at": at.UnixMilli()}
}

func cancelInboxRecycle(id string) bool {
	inboxRecycles.Lock()
	defer inboxRecycles.Unlock()
	timer := inboxRecycles.timers[id]
	if timer == nil {
		return false
	}
	timer.Stop()
	delete(inboxRecycles.timers, id)
	hostlog.Logf("session_recycle", "id=%s outcome=kept reason=undo", id)
	return true
}

// runInboxRecycle closes the agent and removes the checkout unless the session
// came back meanwhile (a new event, a star, a snooze) or its checkout changed.
func runInboxRecycle(id string, archivedAt int64) {
	store, _, err := readSessionStore(sessionStorePath())
	if err == nil {
		if ws := store.Sessions[store.ByAgent[id]]; ws == nil || ws.Inbox == nil ||
			ws.Inbox.ArchivedAt != archivedAt || ws.Inbox.EventAt > archivedAt ||
			ws.Inbox.Starred || ws.Inbox.SnoozeUntil > 0 {
			hostlog.Logf("session_recycle", "id=%s outcome=skipped stage=run reason=inbox_changed", id)
			return
		}
	}
	args, _ := json.Marshal(map[string]any{"id": id, "confirm": true, "only_if_removable": true})
	started := time.Now()
	reply, err := deleteGroupedSession(args)
	if err != nil {
		hostlog.Logf("session_recycle", "id=%s outcome=failed err=%q", id, err.Error())
		return
	}
	hostlog.Logf("session_recycle", "id=%s outcome=done reply=%v ms=%d", id, reply, time.Since(started).Milliseconds())
}

func recycleSkipped(id, reason string) map[string]any {
	hostlog.Logf("session_recycle", "id=%s outcome=skipped stage=run reason=%s", id, reason)
	return map[string]any{"v": 1, "ok": true, "recycled": false, "reason": reason}
}
