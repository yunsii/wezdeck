package main

import (
	"strings"
	"time"
)

// Match the Web list's grace period for a turn that just finished.
const recentFinishedSession = 3 * time.Minute

func (e attentionEntry) asReadOnly() attentionEntry {
	e.Status = "idle"
	e.RunningKind = ""
	e.WaitingKind = ""
	e.RestartPending = false
	return e
}

func archivedCodexTranscript(r recentEntry) string {
	if r.LastStatus != "done" || r.ArchivedTS <= 0 || !sessionIDPattern.MatchString(r.SessionID) || isPendingSessionID(r.SessionID) {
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

func archivedCodexCard(r recentEntry, path string) sessionCard {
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
func restoredShellTranscript(r recentEntry, panes map[string]tmuxPaneSnap) (string, string, string) {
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

func restoredShellCard(r recentEntry, path, agent, cwd string) sessionCard {
	repo, root, tree := gitRepoMeta(cwd)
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
		Cwd: cwd, Repo: repo, RepoRoot: root, Worktree: tree, TmuxSession: r.TmuxSession,
	}
}

// Saved session metadata keeps its transcript reachable after the attention archive expires.
func savedSessionTranscript(id string, recent []recentEntry) (recentEntry, string, string, string) {
	if !sessionIDPattern.MatchString(id) || isPendingSessionID(id) {
		return recentEntry{}, "", "", ""
	}
	path, agent := findTranscript(id)
	cwd := transcriptCwd(path)
	if path == "" || cwd == "" {
		return recentEntry{}, "", "", ""
	}
	for _, r := range recent {
		if r.SessionID == id {
			return r, path, agent, cwd
		}
	}
	return recentEntry{attentionEntry: attentionEntry{SessionID: id}}, path, agent, cwd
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

func appendSavedHistory(cards []sessionCard, pins map[string]int64, annotations map[string]sessionAnnotation, recent []recentEntry, listed, closed map[string]bool, aliases map[string]string) []sessionCard {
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

func savedHistoryDetail(id string, recent []recentEntry) (attentionEntry, string, string, string) {
	if isPendingSessionID(id) || !savedSessionIDs(sessionPinsForList(nil), sessionAnnotationsForList(nil))[id] {
		return attentionEntry{}, "", "", ""
	}
	r, path, agent, cwd := savedSessionTranscript(id, recent)
	entry := r.attentionEntry.asReadOnly()
	entry.TmuxPane = ""
	return entry, path, agent, cwd
}

// carryClearedSavedState follows the conversation the Web list shows. After
// /new or /clear in a pane, the list shows the new session in that pane's
// place; a pin, tags or note on the cleared session move to it. Otherwise the
// old transcript stays listed as saved read-only history, which suppresses
// the redirect and leaves the page on a conversation it can no longer write
// to. live holds the ids listed from panes, before saved history is added.
// Reports whether anything moved, so the caller rereads both files.
func carryClearedSavedState(recent []recentEntry, live map[string]bool, pins map[string]int64, annotations map[string]sessionAnnotation) bool {
	moved := false
	for _, r := range recent {
		from, to := r.SessionID, r.ClearedTo
		if from == "" || from == to || live[from] || !live[to] ||
			isPendingSessionID(to) || !sessionIDPattern.MatchString(to) {
			continue
		}
		if pins[from] > 0 {
			carrySessionPin(from, to, "clear")
			moved = true
		}
		if a, ok := annotations[from]; ok && (len(a.Tags) > 0 || a.FollowUp != "") {
			carrySessionAnnotation(from, to, "clear")
			moved = true
		}
	}
	return moved
}
