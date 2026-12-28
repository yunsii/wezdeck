package main

import (
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// Match the Web list's grace period for a turn that just finished.
const recentFinishedSession = 3 * time.Minute

func readOnlyEntry(e attention.Entry) attention.Entry {
	e.Status = "idle"
	e.RunningKind = ""
	e.WaitingKind = ""
	e.RestartPending = false
	return e
}

func archivedCodexTranscript(r attention.Recent) string {
	if r.LastStatus != "done" || r.ArchivedTS <= 0 || !attention.SessionIDPattern.MatchString(r.SessionID) || isPendingSessionID(r.SessionID) {
		return ""
	}
	if fam := profileFamily(strings.ToLower(strings.TrimSpace(r.AgentName))); fam != "" && fam != "codex" {
		return ""
	}
	if path, agent := findTranscript(r.SessionID); agent == "codex" {
		return path
	}
	return ""
}

func archivedCodexCard(r attention.Recent, path string) sessionCard {
	return sessionCard{
		ID: r.SessionID, Name: r.AgentName, Title: resolveSessionTitle(r.SessionID, path, "codex"),
		Window: r.WindowName, Branch: r.GitBranch, Status: "idle", Agent: "codex",
		Transcript: true, LastPrompt: r.LastUserPrompt, TS: r.ArchivedTS, TimeSource: "archived_at",
		OrderAt: r.LiveTS, OrderSource: "archived_live", DeskIdleS: -1,
	}
}

// Keep a stopped Claude conversation reachable when its original worktree
// window was restored as a shell (for example, its profile is now disabled).
// The window name and recorded cwd must both match; a reused pane id alone
// cannot establish ownership after tmux restarts.
func restoredShellTranscript(r attention.Recent, panes map[string]tmuxPaneSnap) (string, string, string) {
	if r.SessionID == "" || r.ClearedTo != "" || r.TmuxSocket == "" || r.TmuxSession == "" || r.WindowName == "" {
		return "", "", ""
	}
	for key, pane := range panes {
		if !strings.HasPrefix(key, r.TmuxSocket+"|") || pane.session != r.TmuxSession || pane.windowName != r.WindowName {
			continue
		}
		if pane.cmd != "bash" && pane.cmd != "zsh" && pane.cmd != "sh" {
			continue
		}
		if paneHasAgentProcess(r.TmuxSocket, pane.id) {
			continue
		}
		path, agent := findTranscript(r.SessionID)
		cwd := transcriptCwd(path)
		if agent == "claude" && cwd != "" && cwd == pane.cwd {
			return path, agent, cwd
		}
	}
	return "", "", ""
}

func restoredShellCard(r attention.Recent, path, agent, cwd string) sessionCard {
	repo, root, tree, gone := sessionCheckoutMeta(cwd)
	activity := lastTurnAt(path, agent)
	timeSource := "transcript_turn"
	if activity == 0 {
		activity = r.ArchivedTS
		timeSource = "archived_at"
	}
	return sessionCard{
		ID: r.SessionID, Name: r.AgentName, Title: resolveSessionTitle(r.SessionID, path, agent),
		Window: r.WindowName, Branch: r.GitBranch, Status: "idle", Agent: agent,
		Transcript: true, LastPrompt: r.LastUserPrompt, TS: activity, TimeSource: timeSource,
		OrderAt: activity, OrderSource: timeSource, DeskIdleS: -1,
		Cwd: cwd, Repo: repo, RepoRoot: root, Worktree: tree, CheckoutGone: gone, TmuxSession: r.TmuxSession,
	}
}

// Saved session metadata keeps its transcript reachable after the attention archive expires.
func savedSessionTranscript(id string, recent []attention.Recent) (attention.Recent, string, string, string) {
	if !attention.SessionIDPattern.MatchString(id) || isPendingSessionID(id) {
		return attention.Recent{}, "", "", ""
	}
	path, agent := findTranscript(id)
	cwd := transcriptCwd(path)
	if path == "" || cwd == "" {
		return attention.Recent{}, "", "", ""
	}
	for _, r := range recent {
		if r.SessionID == id {
			return r, path, agent, cwd
		}
	}
	return attention.Recent{Entry: attention.Entry{SessionID: id}}, path, agent, cwd
}

func savedSessionIDs(pins map[string]int64, annotations map[string]sessionAnnotation) map[string]bool {
	ids := map[string]bool{}
	for id := range pins {
		ids[id] = true
	}
	for id, value := range annotations {
		if len(value.Tags) > 0 || value.FollowUp != "" {
			ids[id] = true
		}
	}
	return ids
}

func appendSavedHistory(cards []sessionCard, pins map[string]int64, annotations map[string]sessionAnnotation, recent []attention.Recent, listed, closed map[string]bool, aliases map[string]string) []sessionCard {
	for id := range savedSessionIDs(pins, annotations) {
		if listed[id] || closed[id] || isPendingSessionID(id) {
			continue
		}
		r, path, agent, cwd := savedSessionTranscript(id, recent)
		if path == "" {
			continue
		}
		card := restoredShellCard(r, path, agent, cwd)
		card.RepoLabel = aliases[card.Repo]
		cards = append(cards, card)
		listed[id] = true
	}
	return cards
}

func savedHistoryDetail(id string, recent []attention.Recent) (attention.Entry, string, string, string) {
	store := currentSessionStore()
	if isPendingSessionID(id) || !savedSessionIDs(storePins(store), storeAnnotations(store))[id] {
		return attention.Entry{}, "", "", ""
	}
	r, path, agent, cwd := savedSessionTranscript(id, recent)
	entry := readOnlyEntry(r.Entry)
	entry.TmuxPane = ""
	return entry, path, agent, cwd
}

// replacementForArchived finds the live session that took over an archived
// session's pane, including a pending id created for a fresh restart.
// The pane identity also handles rollouts without a cleared_to marker.
func replacementForArchived(id string, recent []attention.Recent, entries map[string]attention.Entry) string {
	for _, r := range recent {
		if (r.SessionID != id && r.ClearedTo != id) || r.TmuxPane == "" {
			continue
		}
		if r.SessionID == id && attention.SessionIDPattern.MatchString(r.ClearedTo) {
			if _, ok := entries[r.ClearedTo]; ok {
				return r.ClearedTo
			}
		}
		for next, e := range entries {
			// same pane number in another tmux session is not this pane
			// (a leaked test fixture once took over a live session this way)
			if next != id && e.TmuxPane == r.TmuxPane && e.TmuxSocket == r.TmuxSocket &&
				(r.TmuxSession == "" || e.TmuxSession == "" || e.TmuxSession == r.TmuxSession) {
				return next
			}
		}
	}
	return ""
}

// clearedReplacement: the live chat that took over id's pane (/new, /clear,
// a fresh restart), or "".
func clearedReplacement(id string, recent []attention.Recent, entries map[string]attention.Entry) string {
	if next := replacementForArchived(id, recent, entries); next != "" {
		return next
	}
	for next, other := range entries {
		if other.ReplacedFrom == id {
			return next
		}
	}
	return ""
}
