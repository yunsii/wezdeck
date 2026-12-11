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

// followMovedPins moves an entry onto the pane that now advertises its
// session pin when its recorded pane no longer holds it: tmux restarted and
// renumbered panes (or the window moved), and the agent was resumed elsewhere
// without a hook rewriting the entry. The stale pane then belonged to another
// tmux session, so the card was dropped, while the live pin was skipped as
// already listed — the session vanished from 会话 and its detail read the
// other pane's profile (2026-12-12). Reports whether anything moved.
func followMovedPins(out map[string]attention.Entry, pins map[string]attention.Entry, snap map[string]tmuxPaneSnap) bool {
	var moved []string
	for id, e := range out {
		pin, ok := pins[id]
		if !ok || (pin.TmuxSocket == e.TmuxSocket && pin.TmuxPane == e.TmuxPane) {
			continue
		}
		p, alive := snap[e.TmuxSocket+"|"+e.TmuxPane]
		stale := !alive ||
			(e.TmuxSession != "" && p.session != e.TmuxSession) ||
			(p.agentSessionID != "" && p.agentSessionID != id)
		if !stale {
			continue
		}
		e.TmuxSocket, e.TmuxSession, e.TmuxPane = pin.TmuxSocket, pin.TmuxSession, pin.TmuxPane
		out[id] = e
		moved = append(moved, id)
	}
	observeMovedPins(moved)
	return len(moved) > 0
}
