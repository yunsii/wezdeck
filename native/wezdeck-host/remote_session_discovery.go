package main

import (
	"encoding/json"
	"os"
)

func readAttentionDoc() (map[string]attentionEntry, []recentEntry, error) {
	data, err := os.ReadFile(attentionFile())
	if err != nil {
		return nil, nil, err
	}
	var doc struct {
		Entries map[string]attentionEntry `json:"entries"`
		Recent  []recentEntry             `json:"recent"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, nil, err
	}
	return doc.Entries, doc.Recent, nil
}

// liveSessions merges attention with archived rows and still-running pinned
// agent panes. Each pane contributes only its current conversation.
func liveSessions() (map[string]attentionEntry, error) {
	entries, recent, err := readAttentionDoc()
	if err != nil {
		return nil, err
	}
	return liveSessionsFrom(entries, recent), nil
}

func liveSessionsFrom(entries map[string]attentionEntry, recent []recentEntry) map[string]attentionEntry {
	out, _, _ := liveSessionsWithContext(entries, recent)
	return out
}

func addPinnedAgentSessions(out map[string]attentionEntry, panes map[string]bool, pins map[string]attentionEntry, snap map[string]tmuxPaneSnap, closed map[string]bool) {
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
		pin.recoveredFromPin = true
		out[id] = pin
		panes[key] = true
		recovered = append(recovered, id)
	}
	observePinnedSessionRecovery(recovered)
}
