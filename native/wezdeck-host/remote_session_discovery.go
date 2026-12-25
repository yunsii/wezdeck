package main

import (
	"maps"
	"slices"
	"strings"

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
	var dormant map[string]attention.Entry
	for id, e := range out {
		pin, ok := pins[id]
		if !ok {
			// pins only lists panes running an agent; a session that moved
			// and was then put to sleep sits in a dormant shell, and its row
			// would keep naming a pane %N recycled for another session
			if dormant == nil {
				dormant = dormantSessionPinsFromSnap(snap)
			}
			pin, ok = dormant[id]
		}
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

// addDormantPins lists sessions asleep in a pinned shell that have no live
// attention entry. After a reboot tmux renumbers panes, and the reachability
// prune archived entries still naming the old %N; followMovedPins only moves
// live entries, so the page fell back to read-only history and a message
// could no longer wake the session (2026-12-23). The dormant marker is
// explicit and recovery clears it, so the pin alone is enough: the archived
// row expires after 7 days. panes is not consulted: a stale entry of another
// session may still name this %N, and the pane's own pin outranks it.
// recent must be sorted newest first.
func addDormantPins(out map[string]attention.Entry, panes map[string]bool, recent []attention.Recent, snap map[string]tmuxPaneSnap, closed map[string]bool) {
	var recovered []string
	for id, pin := range dormantSessionPinsFromSnap(snap) {
		key := pin.TmuxSocket + "|" + pin.TmuxPane
		if _, exists := out[id]; exists || closed[id] {
			continue
		}
		p := snap[key]
		e := attention.Entry{SessionID: id, AgentName: profileFamily(p.profile)}
		for _, r := range recent {
			if r.SessionID == id {
				e = r.Entry
				e.TS, e.ArchivedOrderAt = r.ArchivedTS, r.LiveTS
				break
			}
		}
		e.TmuxSocket, e.TmuxSession, e.TmuxPane = pin.TmuxSocket, pin.TmuxSession, pin.TmuxPane
		e.WindowName = p.windowName
		e.RecoveredFromPin = true
		out[id] = readOnlyEntry(e)
		panes[key] = true
		recovered = append(recovered, id)
	}
	observeDormantPins(recovered)
}

// dropRecycledPaneEntries removes entries whose pane id now lives in another
// tmux session and that followMovedPins found no pin for: tmux gave the id to
// a new pane, so the entry's agent is gone. Kept, it held that pane's key —
// the chat really running there was never listed — and rebinds took it for
// the pane's chat (2026-12-25). Sends already refused it (paneState checks
// the session name). Reports whether anything was dropped.
func dropRecycledPaneEntries(out map[string]attention.Entry, snap map[string]tmuxPaneSnap) bool {
	var dropped []string
	for id, e := range out {
		if e.TmuxSession == "" {
			continue
		}
		p, alive := snap[e.TmuxSocket+"|"+e.TmuxPane]
		if alive && p.session != "" && p.session != e.TmuxSession {
			delete(out, id)
			dropped = append(dropped, id)
		}
	}
	observeRecycledPaneEntries(dropped)
	return len(dropped) > 0
}

func dormantSessionPinsFromSnap(snap map[string]tmuxPaneSnap) map[string]attention.Entry {
	out := map[string]attention.Entry{}
	// the default server is snapshotted as "" and by its path: sorted keys
	// pick the path every time, as agentSessionPinsFromSnap does
	for _, key := range slices.Sorted(maps.Keys(snap)) {
		p := snap[key]
		if !p.dormant || !attention.SessionIDPattern.MatchString(p.agentSessionID) {
			continue
		}
		if _, taken := out[p.agentSessionID]; taken {
			continue
		}
		socket, _, _ := strings.Cut(key, "|")
		out[p.agentSessionID] = attention.Entry{SessionID: p.agentSessionID, TmuxSocket: socket, TmuxSession: p.session, TmuxPane: p.id}
	}
	return out
}
