package main

import (
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// liveSessions merges attention with archived rows and still-running pinned
// agent panes. Each pane contributes only its current conversation.
func liveSessions() (map[string]attention.Entry, error) {
	entries, recent, err := attention.Read()
	if err != nil {
		return nil, err
	}
	return liveSessionsFrom(entries, recent), nil
}

func liveSessionsFrom(entries map[string]attention.Entry, recent []attention.Recent) map[string]attention.Entry {
	out, _, _ := liveSessionsWithContext(entries, recent)
	return out
}

func addPinnedAgentSessions(out map[string]attention.Entry, panes map[string]bool, pins map[string]attention.Entry, snap map[string]tmuxPaneSnap, closed map[string]bool) {
	var recovered []string
	for id, pin := range pins {
		key := pin.TmuxSocket + "|" + pin.TmuxPane
		if panes[key] || closed[id] {
			continue
		}
		if _, exists := out[id]; exists {
			continue
		}
		p := snap[key]
		pin.AgentName = paneAgentFamily(pin, p.cmd, p.profile)
		pin.WindowName = p.windowName
		pin.RecoveredFromPin = true
		out[id] = pin
		panes[key] = true
		recovered = append(recovered, id)
	}
	observePinnedSessionRecovery(recovered)
}
