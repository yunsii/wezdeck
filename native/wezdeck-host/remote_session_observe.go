package main

// State-transition-gated observability for attention/redirect projection
// anomalies (docs/logging-conventions.md): emit once per signature change so
// 1 s polls never spam relay.log, while malformed entries leave an
// immediately greppable signal.

import (
	"sort"
	"strings"
	"sync"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

var sessionAnomalyObs = struct {
	mu                    sync.Mutex
	lastMissingPaneSig    string
	lastPinnedRecoverySig string
	lastMovedPinSig       string
	lastDormantPinSig     string
	lastRecycledPaneSig   string
}{}

func observeMissingPaneEntries(ids []string) {
	sort.Strings(ids)
	sig := strings.Join(ids, ",")
	sessionAnomalyObs.mu.Lock()
	changed := sig != sessionAnomalyObs.lastMissingPaneSig
	sessionAnomalyObs.lastMissingPaneSig = sig
	sessionAnomalyObs.mu.Unlock()
	if !changed || len(ids) == 0 {
		return
	}
	sample := ids
	if len(sample) > 5 {
		sample = sample[:5]
	}
	hostlog.Logf("attention_anomaly", "kind=entry_missing_pane count=%d ids=%s", len(ids), strings.Join(sample, ","))
}

func observePinnedSessionRecovery(ids []string) {
	sort.Strings(ids)
	sig := strings.Join(ids, ",")
	sessionAnomalyObs.mu.Lock()
	changed := sig != sessionAnomalyObs.lastPinnedRecoverySig
	sessionAnomalyObs.lastPinnedRecoverySig = sig
	sessionAnomalyObs.mu.Unlock()
	if changed && len(ids) > 0 {
		hostlog.Logf("session_discovery", "source=tmux_pin outcome=recovered count=%d", len(ids))
	}
}

func recentPendingIDsForPane(recent []attention.Recent, socket, pane string) map[string]bool {
	if pane == "" {
		return nil
	}
	var out map[string]bool
	add := func(id string) {
		if !strings.HasPrefix(id, "pending-") {
			return
		}
		if out == nil {
			out = map[string]bool{}
		}
		out[id] = true
	}
	for _, r := range recent {
		if r.TmuxPane == pane && r.TmuxSocket == socket {
			add(r.SessionID)
			add(r.ClearedTo)
		}
	}
	return out
}

// observeMovedPins logs once per change of the set of entries followed onto
// the pane that now carries their pin (followMovedPins).
func observeMovedPins(ids []string) {
	sort.Strings(ids)
	sig := strings.Join(ids, ",")
	sessionAnomalyObs.mu.Lock()
	changed := sig != sessionAnomalyObs.lastMovedPinSig
	sessionAnomalyObs.lastMovedPinSig = sig
	sessionAnomalyObs.mu.Unlock()
	if changed && len(ids) > 0 {
		hostlog.Logf("session_discovery", "source=tmux_pin outcome=moved count=%d ids=%s", len(ids), sig)
	}
}

// observeDormantPins logs once per change of the set of sleeping sessions
// listed from their pane pin because attention holds no live entry for them.
func observeDormantPins(ids []string) {
	sort.Strings(ids)
	sig := strings.Join(ids, ",")
	sessionAnomalyObs.mu.Lock()
	changed := sig != sessionAnomalyObs.lastDormantPinSig
	sessionAnomalyObs.lastDormantPinSig = sig
	sessionAnomalyObs.mu.Unlock()
	if changed && len(ids) > 0 {
		hostlog.Logf("session_discovery", "source=dormant_pin outcome=recovered count=%d ids=%s", len(ids), sig)
	}
}

// observeRecycledPaneEntries logs once per change of the set of entries
// dropped because their pane id now belongs to another tmux session
// (dropRecycledPaneEntries).
func observeRecycledPaneEntries(ids []string) {
	sort.Strings(ids)
	sig := strings.Join(ids, ",")
	sessionAnomalyObs.mu.Lock()
	changed := sig != sessionAnomalyObs.lastRecycledPaneSig
	sessionAnomalyObs.lastRecycledPaneSig = sig
	sessionAnomalyObs.mu.Unlock()
	if changed && len(ids) > 0 {
		hostlog.Logf("session_discovery", "source=attention outcome=pane_recycled count=%d ids=%s", len(ids), sig)
	}
}
