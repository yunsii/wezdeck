package main

// Claude Code writes the compaction summary ahead of time while the turn goes
// on, and its PreCompact hook fires when that starts: the entry says
// compacting though the agent is working. With a long tool call running no
// hook follows to clear it, and the page said 正在压缩上下文… 5m 12s over a
// Bash call (2026-12-17). A compaction that blocks the turn runs between
// model calls, with no tool call open, so an open call tells them apart.

import (
	"sync"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// openCall: a tool call of the turn begun at since (ms) has no result yet.
// Older ones do not count: an agent that died mid-call leaves one open for
// good. A backgrounded call has its result already. Callers hold
// transcriptsMu when t is shared.
func (t *transcript) openCall(since int64) bool {
	for _, idx := range t.tools {
		if idx < len(t.messages) && parseTranscriptTimeMS(t.messages[idx].TS) >= since {
			return true
		}
	}
	return false
}

var precomputeLogged = struct {
	sync.Mutex
	at map[string]int64
}{at: map[string]int64{}}

// settlePrecompute drops running_kind=compacting while a tool call runs.
func settlePrecompute(e attention.Entry, t *transcript, agent string) attention.Entry {
	if agent != "claude" || e.RunningKind != "compacting" || e.TurnStarted <= 0 {
		return e
	}
	transcriptsMu.Lock()
	open := t.openCall(e.TurnStarted)
	transcriptsMu.Unlock()
	if !open {
		return e
	}
	e.RunningKind = ""
	precomputeLogged.Lock()
	first := precomputeLogged.at[e.SessionID] != e.CompactStarted
	precomputeLogged.at[e.SessionID] = e.CompactStarted
	precomputeLogged.Unlock()
	if first {
		hostlog.Logf("session_compaction", "id=%s outcome=precompute_hidden compact_started=%d", e.SessionID, e.CompactStarted)
	}
	return e
}
