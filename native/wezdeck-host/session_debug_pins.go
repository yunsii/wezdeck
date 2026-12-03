package main

import (
	"sort"
	"strings"
	"sync"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// A failed first turn may never emit an attention entry. Keep only explicitly
// marked debug panes visible while their agent process and session pin survive.
func addDebugUnavailablePins(entries map[string]attentionEntry, occupied map[string]bool, snap map[string]tmuxPaneSnap, closed map[string]bool) {
	var recovered []string
	for paneKey, pane := range snap {
		id := pane.agentSessionID
		if !pane.debugUnavailable || !sessionIDPattern.MatchString(id) || closed[id] || occupied[paneKey] {
			continue
		}
		if _, exists := entries[id]; exists {
			continue
		}
		socket, _, _ := strings.Cut(paneKey, "|")
		entry := attentionEntry{
			SessionID: id, TmuxSocket: socket, TmuxSession: pane.session, TmuxPane: pane.id,
			Status: "idle", AgentName: profileFamily(pane.profile), WindowName: pane.windowName,
			TS: pane.windowActivity,
		}
		if !isAgentPaneSnap(pane, entry) {
			continue
		}
		entries[id] = entry
		occupied[paneKey] = true
		recovered = append(recovered, id)
	}
	observeDebugUnavailablePins(recovered)
}

var debugPinsObserved = struct {
	sync.Mutex
	last string
}{}

func observeDebugUnavailablePins(ids []string) {
	sort.Strings(ids)
	signature := strings.Join(ids, ",")
	debugPinsObserved.Lock()
	changed := signature != debugPinsObserved.last
	debugPinsObserved.last = signature
	debugPinsObserved.Unlock()
	if changed && len(ids) > 0 {
		hostlog.Logf("session_debug_pin", "outcome=recovered count=%d ids=%s", len(ids), signature)
	}
}
