package main

// Remote interaction with agent sessions (docs/remote-sessions.md):
// read live agents from attention.json, render a transcript or screen tail, and write under guards:
//
//   - one writer: a tmux-hosted session only ever receives a paste into its
//     own TUI (never a second process resuming the same session id);
//   - mid-turn only for Claude Code (it queues input itself); other agents
//     once the turn is over or only background tasks are left;
//   - not while someone typed at the desk in the last DeskIdle seconds;
//   - every write is signed by an approved device key (ECDSA P-256, the
//     private key never leaves the phone) — Cloudflare cannot forge one;
//   - every write is logged (category=relay event=write).

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// deskIdle: a phone write waits this long after the last input at the desk
// (tmux client_activity: keys, mouse, focus) so it never lands in the middle
// of someone typing there. 30 s blocked the phone for half a minute after
// merely answering a prompt at the desk; the phone now counts down and
// resends on its own ("retry in Ns").
const deskIdle = 10 * time.Second

var sessionCatalogEpoch = time.Now().UTC().Format(time.RFC3339Nano)

// sessionFocus: the payload for the local Runtime's sessions/focus (the web
// console's 在终端中打开, this computer only) — the attention row that
// action looks up: the live entry, or the archived one by id + archived_ts
// (also for a session that took over a cleared pane, which has no row of its
// own yet).
//
// detached: no tmux client shows the session (a phone-started session made
// before open-task-window learned to join the repo's WezTerm session), so
// the jump would only raise WezTerm on some other pane — the page says so
// instead of claiming a switch.
func sessionFocus(id string, e attention.Entry) map[string]any {
	attached := true
	if e.TmuxSession != "" {
		attached = tmuxSessionAttached(e.TmuxSocket, e.TmuxSession)
	}
	return sessionFocusWithAttached(id, e, attached, true)
}

func sessionFocusWithAttached(id string, e attention.Entry, attached, known bool) map[string]any {
	out := map[string]any{"session_id": id}
	if e.ArchivedID != "" {
		out = map[string]any{"session_id": e.ArchivedID, "recent": true, "archived_ts": e.ArchivedTS}
	}
	if e.TmuxSession != "" && known && !attached {
		out["detached"] = true
		out["tmux_session"] = e.TmuxSession
	}
	return out
}

// tmuxSessionAttached: a client shows the session; unknown (tmux failed)
// counts as attached so a hiccup never blocks the jump.
func tmuxSessionAttached(socket, session string) bool {
	out, err := tmux.Command(socket, "display-message", "-p", "-t", "="+session+":", "#{session_attached}").Output()
	if err != nil {
		return true
	}
	return strings.TrimSpace(string(out)) != "0"
}

var transcriptCwdPattern = regexp.MustCompile(`"cwd"\s*:\s*"((?:\\.|[^"\\])*)"`)

// transcriptCwd keeps archived sessions visible after a WSL restart removed
// their tmux panes. Codex and Claude both record cwd near the transcript head.
func transcriptCwd(path string) string {
	if path == "" {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 128*1024))
	if err != nil {
		return ""
	}
	m := transcriptCwdPattern.FindSubmatch(b)
	if len(m) != 2 {
		return ""
	}
	value, err := strconv.Unquote(`"` + string(m[1]) + `"`)
	if err != nil {
		return ""
	}
	return value
}

// agentCommands: what an agent TUI pane runs (pane_current_command).
var agentCommands = map[string]bool{"claude": true, "codex": true, "grok": true, "grok.real": true, "agy": true}

func liveSessionsWithContext(entries map[string]attention.Entry, recent []attention.Recent) (map[string]attention.Entry, map[string]tmuxPaneSnap, map[string]bool) {
	out := map[string]attention.Entry{}
	panes := map[string]bool{}
	sockets := map[string]bool{}
	closed := closedSessionsSet()
	var missingPaneIDs []string
	for id, e := range entries {
		if closed[id] {
			continue
		}
		if e.TmuxPane == "" {
			missingPaneIDs = append(missingPaneIDs, id)
			continue
		}
		out[id] = e
		panes[e.TmuxSocket+"|"+e.TmuxPane] = true
		sockets[e.TmuxSocket] = true
	}
	observeMissingPaneEntries(missingPaneIDs)
	for _, r := range recent {
		if r.TmuxPane != "" {
			sockets[r.TmuxSocket] = true
		}
	}
	if os.Getenv("WEZDECK_ATTENTION_FILE") == "" {
		sockets[""] = true
	}
	snap := snapshotTmuxPanes(sockets)
	// session_id → pane still advertising that pin (another window may keep
	// running a session this pane's cleared_to replaced).
	pins := agentSessionPinsFromSnap(snap)
	moved := followMovedPins(out, pins, snap)
	if dropRecycledPaneEntries(out, snap) || moved {
		panes = map[string]bool{}
		for _, e := range out {
			panes[e.TmuxSocket+"|"+e.TmuxPane] = true
		}
	}
	sort.Slice(recent, func(i, j int) bool { return recent[i].ArchivedTS > recent[j].ArchivedTS })
	paneMeta := recentPaneMeta(recent)
	for _, r := range recent {
		key := r.TmuxSocket + "|" + r.TmuxPane
		if r.SessionID == "" || r.TmuxPane == "" || panes[key] || closed[r.SessionID] {
			continue
		}
		p, alive := snap[key]
		if alive && r.TmuxSession != "" && p.session != r.TmuxSession {
			continue
		}
		if !alive {
			continue
		}
		cmd, profile := p.cmd, p.profile
		isAgent := isAgentPaneSnap(p, r.Entry)
		starting := !isAgent && isPendingSessionID(r.ClearedTo) &&
			agentCommands[profileFamily(profile)] && paneHasLauncherProcessSnap(p)
		if !isAgent && !starting {
			continue
		}
		if r.ClearedTo == "" && cmd != "codex" && archivedCodexTranscript(r) != "" {
			continue
		}
		panes[key] = true
		e := r.Entry
		backfillRecentPaneMeta(&e, paneMeta, key, p.session)
		e.Status = "idle"
		e.WaitingKind = ""
		e.RunningKind = ""
		e.TS = r.ArchivedTS
		e.ArchivedID, e.ArchivedTS = r.SessionID, r.ArchivedTS
		if r.LastStatus == "done" {
			e.ArchivedOrderAt = r.LiveTS
		}
		// /new or /clear in this pane: the hook archived the old session and
		// marked it cleared_to the new one, which has no entry until its
		// first prompt. List the new session in its place (idle, empty,
		// sendable) so the phone can follow; the old id answers replaced_by.
		if next := r.ClearedTo; attention.SessionIDPattern.MatchString(next) && next != r.SessionID {
			if current, taken := out[next]; !taken || current.TmuxPane == "" {
				e.ReplacedFrom = r.SessionID
				e.RestartPending = starting
				e.ArchivedOrderAt = 0
				e.SessionID = next
				e.LastUserPrompt = ""
				e.AgentName = ""
				out[next] = e
			}
			// Same session id may still be the live pin on another pane
			// (two worktree windows): keep listing it there.
			if pin, ok := pins[r.SessionID]; ok &&
				(pin.TmuxSocket != r.TmuxSocket || pin.TmuxPane != r.TmuxPane) {
				if _, taken := out[r.SessionID]; !taken {
					out[r.SessionID] = pin
					panes[pin.TmuxSocket+"|"+pin.TmuxPane] = true
				}
			}
			continue
		}
		if !paneOwnsSessionAgent(cmd, profile, r.AgentName) {
			continue
		}
		out[r.SessionID] = e
	}
	addPinnedAgentSessions(out, panes, pins, snap, closed)
	addDormantPins(out, panes, recent, snap, closed)
	addDebugUnavailablePins(out, panes, snap, closed)
	return out, snap, closed
}

// deskActivity: newest keyboard activity of any client attached to the
// session (unix seconds), 0 when none is attached.
func deskActivity(e attention.Entry) int64 {
	out, err := tmux.Command(e.TmuxSocket, "list-clients", "-t", e.TmuxSession, "-F", "#{client_activity}").Output()
	if err != nil {
		return 0
	}
	var newest int64
	for _, line := range strings.Fields(string(out)) {
		if v, err := strconv.ParseInt(line, 10, 64); err == nil && v > newest {
			newest = v
		}
	}
	return newest
}

func listSessions() (any, error) {
	return listSessionsWithTiming(false, nil)
}

func listSessionsFor(includeArchived bool) (any, error) {
	return listSessionsWithTiming(includeArchived, nil)
}

func listSessionsWithTiming(includeArchived bool, timing *rpcTiming) (any, error) {
	if err := checkSessionRestoreReady(); err != nil {
		return nil, err
	}
	t0 := time.Now()
	active, recent, err := attention.Read()
	timing.add("read_ms", time.Since(t0))
	if err != nil {
		return nil, err
	}
	t1 := time.Now()
	entries, paneSnap, closed := liveSessionsWithContext(active, recent)
	timing.add("live_ms", time.Since(t1))
	tCards := time.Now()
	now := time.Now()
	cards := []sessionCard{}
	gitCache := map[string][3]string{} // cwd → repo, repoRoot, worktree
	deskBySock := map[string]map[string]int64{}
	visits := worktreeVisits()
	aliases := parseRepoAliases(repoAliasSpec())
	for id, e := range entries {
		if e.TmuxPane == "" {
			continue
		}
		p, alive := paneSnap[e.TmuxSocket+"|"+e.TmuxPane]
		if alive && e.TmuxSession != "" && p.session != e.TmuxSession {
			continue
		}
		archived := false
		if !alive {
			if !includeArchived {
				continue
			}
			path, agent := findTranscript(id)
			cwd := transcriptCwd(path)
			if path == "" || cwd == "" {
				continue
			}
			if agent == "" {
				agent = e.AgentName
			}
			p = tmuxPaneSnap{cwd: cwd, cmd: "archived", profile: agent, attached: false}
			archived = true
		}
		cwd, cmd, index, profile, interrupt := p.cwd, p.cmd, p.index, p.profile, p.interrupt
		shellReadOnly := alive && !(isPendingSessionID(e.SessionID) && e.RestartPending) && (cmd == "bash" || cmd == "zsh" || cmd == "sh") &&
			!isAgentPaneSnap(p, e)
		readOnly := archived || codexPaneUnavailable(e.AgentName, cmd) || shellReadOnly
		if readOnly && !shellReadOnly && e.TS > 0 && now.Sub(time.UnixMilli(e.TS)) >= recentFinishedSession {
			continue
		}
		if readOnly {
			if path, _ := findTranscript(e.SessionID); path != "" {
				if recordedCwd := transcriptCwd(path); recordedCwd != "" {
					cwd = recordedCwd
				}
			}
			e = readOnlyEntry(e)
		} else if sessionInterrupted(e, interrupt) {
			e.Status = "idle"
			e.RunningKind = ""
		} else if agentShutdown(e) {
			e.Status = "idle" // resumed after a sleep: the exit was no turn
		}
		card := sessionCard{ID: id, Name: e.AgentName, Window: e.WindowName, Cwd: cwd, Branch: e.GitBranch,
			Status: e.Status, WaitingKind: e.WaitingKind, LastPrompt: e.LastUserPrompt, TS: e.TS, Agent: "agent",
			TimeSource:  "attention",
			RunningKind: e.RunningKind, RestartPending: e.RestartPending, Background: backgroundOf(e),
			TmuxSession: e.TmuxSession, TmuxPane: e.TmuxPane, PaneIndex: index, PaneRole: paneRole(index),
			AgentProfile: profile, TicketID: ticketIDForSession(e, cwd)}
		if shellReadOnly {
			card.TmuxPane = ""
		}
		if family := paneAgentFamily(e, cmd, profile); family != "" {
			card.Agent = family
		}
		if alive && !readOnly {
			card.Upgrade = cardUpgrade(id, p.pid, card.Agent)
			card.Permission = p.permission
		}
		if e.TmuxSession != "" {
			card.Detached = !p.attached
		}
		if meta, ok := gitCache[cwd]; ok {
			card.Repo, card.RepoRoot, card.Worktree = meta[0], meta[1], meta[2]
		} else {
			repo, root, wt := gitRepoMeta(cwd)
			gitCache[cwd] = [3]string{repo, root, wt}
			card.Repo, card.RepoRoot, card.Worktree = repo, root, wt
		}
		if label := aliases[card.Repo]; label != "" {
			card.RepoLabel = label
		}
		card.Visited = visitOf(visits, card.Worktree, cwd)
		card.WorktreeDescription = checkoutDescription(card.RepoRoot, card.Worktree, card.Branch)
		// Activity = when the conversation last moved: the newest turn in the
		// transcript (remote_activity.go); the status ts (bumped for
		// background-only sessions) and tmux window_activity (any pane in the
		// window, TUI redraws) would reorder idle sessions, so they are only
		// the fallback for agents without a transcript.
		if path, agent := findTranscript(e.SessionID); path != "" {
			if !readOnly && !paneOwnsSessionAgent(cmd, profile, agent) {
				continue
			}
			e = settleClaudeAPIError(e, path, agent)
			card.Status, card.RunningKind = e.Status, e.RunningKind
			card.TurnFailed = agent == "claude" && card.Status == "done" && claudeLatestTurnFailed(path)
			card.Agent = agent
			card.Transcript = true
			if agent == "codex" {
				card.Backend = codexBackend(path)
			}
			card.Title = resolveSessionTitle(e.SessionID, path, agent)
			// the newest turn's own timestamp; mtime only for formats
			// without one (remote_activity.go: Claude touches idle files)
			if at := lastTurnAt(path, agent); at > 0 {
				card.TS = at
				card.TimeSource = "transcript_turn"
			} else if info, err := os.Stat(path); err == nil {
				card.TS = info.ModTime().UnixMilli()
				card.TimeSource = "transcript_mtime"
			}
			// Agy has no PermissionRequest hook: mirror the detail page's screen
			// permission detection so the list, unread badge, and Alt+j show waiting.
			if agent == "agy" && card.Status == "running" && card.WaitingKind == "" && agyListCardWaiting(e, path) {
				card.Status = "waiting"
				card.WaitingKind = "permission_prompt"
			}
			if agent == "claude" && alive && !readOnly {
				card.Background = withLiveTasks(card.Background, listMonitors(path, p.pid))
			}
			// the list's 进行中 row shows the agent's newest step
			if card.Status == "running" && !readOnly {
				root := card.Worktree
				if root == "" {
					root = card.Cwd
				}
				card.Activity = latestActivity(path, agent, root)
			}
		} else {
			windowAt := int64(0)
			if card.TS <= 0 {
				if p.windowActivity > 0 {
					windowAt = p.windowActivity
				} else {
					windowAt = windowActivity(e)
				}
			}
			card.TS, card.TimeSource = sessionFallbackTime(card.TS, windowAt)
		}
		card.OrderAt = sessionOrderAt(e, card.TS)
		card.OrderSource = sessionOrderSource(e, card.TimeSource)
		observeSessionOrder(card, e.TS)
		sockDesk, cachedDesk := deskBySock[e.TmuxSocket]
		if !cachedDesk {
			sockDesk = deskActivityBySession(e.TmuxSocket)
			deskBySock[e.TmuxSocket] = sockDesk
		}
		if act := sockDesk[e.TmuxSession]; act > 0 {
			card.DeskIdleS = now.Unix() - act
		} else {
			card.DeskIdleS = -1
		}
		cards = append(cards, card)
	}
	listed := make(map[string]bool, len(cards))
	for _, card := range cards {
		listed[card.ID] = true
	}
	for _, r := range recent {
		if _, live := entries[r.SessionID]; live || listed[r.SessionID] || closed[r.SessionID] {
			continue
		}
		if path, agent, cwd := restoredShellTranscript(r, paneSnap); path != "" {
			card := restoredShellCard(r, path, agent, cwd)
			card.RepoLabel = aliases[card.Repo]
			card.Visited = visitOf(visits, card.Worktree, cwd)
			cards = append(cards, card)
			listed[r.SessionID] = true
		}
	}
	if includeArchived {
		for _, r := range recent {
			if _, live := entries[r.SessionID]; live || listed[r.SessionID] || r.ClearedTo != "" || closed[r.SessionID] ||
				replacementForArchived(r.SessionID, recent, entries) != "" ||
				now.Sub(time.UnixMilli(r.ArchivedTS)) >= recentFinishedSession {
				continue
			}
			if path := archivedCodexTranscript(r); path != "" {
				cards = append(cards, archivedCodexCard(r, path))
				listed[r.SessionID] = true
			}
		}
	}
	timing.add("cards_ms", time.Since(tCards))
	tPost := time.Now()
	// Resume on pane A while the prior "new" session still runs on pane B:
	// both would list; the empty splash on A is noise — drop it when B still
	// has visible chat (same worktree). A fresh /new with no sibling content
	// stays (needs a row for the first message).
	cards = dropEmptyHandoffSplashes(cards, recent)
	listed = make(map[string]bool, len(cards))
	for _, c := range cards {
		listed[c.ID] = true
	}
	// Bind live chats to WezDeck sessions first: pins and annotations live
	// on sessions and are read through each session's current chat.
	store := bindListedChats(cards, entries)
	pins, annotations := storePins(store), storeAnnotations(store)
	cards = appendSavedHistory(cards, pins, annotations, recent, listed, closed, aliases)
	fillWDSessions(cards, store)
	recordInboxEvents(cards, entries, store)
	for i := range cards {
		cards[i].Tags = annotations[cards[i].ID].Tags
		cards[i].FollowUp = annotations[cards[i].ID].FollowUp
	}
	// newest conversation activity first
	sort.Slice(cards, func(i, j int) bool { return cards[i].TS > cards[j].TS })
	spawnGroups, spawnProposals := spawnListState(cards, store)
	jobs := activeNewSessionJobsFor(cards)
	timing.add("post_ms", time.Since(tPost))
	tCap := time.Now()
	capacity := repoCapacities(cards)
	timing.add("capacity_ms", time.Since(tCap))
	tOrder := time.Now()
	order := chatOrderFor(cards)
	timing.add("chat_order_ms", time.Since(tOrder))
	tLook := time.Now()
	looks := repoLooksFor(cards)
	timing.add("repo_look_ms", time.Since(tLook))
	return map[string]any{
		"v": 1, "ok": true, "sessions": cards, "host_epoch": sessionCatalogEpoch,
		"creating_jobs": jobs, "repo_capacity": capacity, "chat_order": order,
		"tag_colors":   tagColorsOf(store),
		"inbox_tags":   inboxTagsOf(store),
		"repo_looks":   looks,
		"spawn_groups": spawnGroups, "spawn_proposals": spawnProposals,
	}, nil
}

func backgroundOf(e attention.Entry) []attention.BgTask {
	if e.RunningKind != "background" || e.Bg.Tasks == nil {
		return []attention.BgTask{}
	}
	out := make([]attention.BgTask, 0, len(e.Bg.Tasks))
	for _, t := range e.Bg.Tasks {
		out = append(out, attention.BgTask{ID: t.ID, Type: t.Type, Summary: strutil.Clip(t.Summary, 120)})
	}
	return out
}

func sessionDetail(args json.RawMessage) (any, error) {
	return sessionDetailWithTiming(args, false, nil)
}

func sessionDetailFor(args json.RawMessage, includeArchived bool) (any, error) {
	return sessionDetailWithTiming(args, includeArchived, nil)
}

func sessionDetailWithTiming(args json.RawMessage, includeArchived bool, timing *rpcTiming) (any, error) {
	var a sessionArgs
	if json.Unmarshal(args, &a) != nil || !attention.SessionIDPattern.MatchString(a.ID) {
		return nil, errors.New("invalid session id")
	}
	if sessionWasClosed(a.ID) {
		return nil, errors.New("session not found (ended or not tracked)")
	}
	if a.Limit <= 0 {
		a.Limit = 60
	}
	if a.Limit > 5000 {
		a.Limit = 5000
	}
	tRead := time.Now()
	active, recent, err := attention.Read()
	timing.add("read_ms", time.Since(tRead))
	if err != nil {
		return nil, err
	}
	tLive := time.Now()
	entries, paneSnap, _ := liveSessionsWithContext(active, recent)
	timing.add("live_ms", time.Since(tLive))
	tMeta := time.Now()
	e, ok := entries[a.ID]
	path, agent := "", ""
	cwd, cmd, profile, panePermission := "", "", "", ""
	var paneIndex int
	paneAlive, paneAttached := false, true
	interrupted := false
	readOnly := false
	// cleared in its pane (/new, /clear) and not asked for as history: point
	// the page at the chat that took its place before replaying a pinned
	// session's old chat read-only — callWithSession binds and retries on it
	if !ok && a.Chat != a.ID {
		if next := clearedReplacement(a.ID, recent, entries); next != "" {
			return map[string]any{"v": 1, "ok": true, "id": a.ID, "replaced_by": next, "status": "idle"}, nil
		}
	}
	if !ok {
		e, path, agent, cwd = savedHistoryDetail(a.ID, recent)
		readOnly = path != ""
	}
	if !ok && !readOnly && a.Chat == a.ID && isEarlierChat(a.ID) {
		// an earlier chat of a WezDeck session, asked for by name
		var r attention.Recent
		r, path, agent, cwd = savedSessionTranscript(a.ID, recent)
		e = readOnlyEntry(r.Entry)
		e.TmuxPane = ""
		readOnly = path != ""
	}
	if !ok && !readOnly {
		if next := clearedReplacement(a.ID, recent, entries); next != "" {
			return map[string]any{"v": 1, "ok": true, "id": a.ID, "replaced_by": next, "status": "idle"}, nil
		}
		for _, r := range recent {
			if r.SessionID != a.ID || sessionWasClosed(a.ID) {
				continue
			}
			if p, family, recordedCwd := restoredShellTranscript(r, paneSnap); p != "" {
				path, agent, cwd = p, family, recordedCwd
				e = readOnlyEntry(r.Entry)
				e.TmuxPane = ""
				readOnly = true
			}
			break
		}
		if includeArchived {
			for _, r := range recent {
				if r.SessionID == a.ID && !sessionWasClosed(a.ID) {
					if path = archivedCodexTranscript(r); path != "" {
						e = attention.Entry{SessionID: a.ID, Status: "idle", TS: r.ArchivedTS,
							AgentName: r.AgentName, WindowName: r.WindowName, GitBranch: r.GitBranch}
						agent, readOnly = "codex", true
					}
					break
				}
			}
		}
		if !readOnly {
			return nil, errors.New("session not found (ended or not tracked)")
		}
	} else if ok {
		path, agent = findTranscript(e.SessionID)
		var interrupt string
		if p, alive := paneSnap[e.TmuxSocket+"|"+e.TmuxPane]; alive {
			cwd, cmd, paneIndex, profile, panePermission, interrupt, paneAlive, paneAttached = p.cwd, p.cmd, p.index, p.profile, p.permission, p.interrupt, true, p.attached
		}
		readOnly = codexPaneUnavailable(e.AgentName, cmd)
		if paneAlive && !(isPendingSessionID(e.SessionID) && e.RestartPending) && (cmd == "bash" || cmd == "zsh" || cmd == "sh") &&
			!isAgentPaneSnap(paneSnap[e.TmuxSocket+"|"+e.TmuxPane], e) {
			readOnly = true
		}
		interrupted = !readOnly && paneAlive && sessionInterrupted(e, interrupt)
		if readOnly {
			e = readOnlyEntry(e)
		} else if agentShutdown(e) {
			e.Status = "idle"
		} else if interrupted {
			e.Status = "idle"
			e.RunningKind = ""
		}
		if !readOnly && path != "" && paneAlive && !paneOwnsSessionAgent(cmd, profile, agent) {
			path, agent = "", ""
		}
	}
	if readOnly && path != "" {
		if recordedCwd := transcriptCwd(path); recordedCwd != "" {
			cwd = recordedCwd
		}
	}
	if !readOnly {
		// the page reading it hears of a change at once (session_watch.go)
		sessionWatch.touch(a.ID, watchedFiles(path, agent), time.Now())
	}
	// ts: the entry's last change, so the page's seen-ack (clear with ts)
	// clears this state only, not a newer one
	out := map[string]any{"v": 1, "ok": true, "id": a.ID, "status": e.Status, "ts": e.TS, "waiting_kind": e.WaitingKind, "restart_pending": e.RestartPending,
		"running_kind": e.RunningKind, "background": enrichBackground(backgroundOf(e), nil, e.SessionID), "agent": "agent",
		"name": e.AgentName, "window": e.WindowName, "branch": e.GitBranch}
	if profile != "" {
		out["agent_profile"] = profile
	}
	if interrupted {
		out["interrupted"] = true
	}
	// mid-turn progress from hooks, not the screen: when the turn / the
	// compaction began (the phone ticks the elapsed time itself)
	if e.Status == "running" || e.Status == "waiting" {
		if e.TurnStarted > 0 {
			out["turn_started"] = e.TurnStarted
		}
		if e.RunningKind == "compacting" && e.CompactStarted > 0 {
			out["compact_started"] = e.CompactStarted
		}
	}
	if path == "" {
		// no transcript yet (a fresh session after /new): the pane's command
		// or managed profile still says which agent it is
		if paneAlive {
			if family := paneAgentFamily(e, cmd, profile); family != "" {
				agent = family
				out["agent"] = agent
			}
		}
		if mode := resolveSessionMode(e, agent, paneAlive, panePermission, nil); mode != "" {
			out["mode"] = mode
		}
	}
	if paneAlive && cwd != "" {
		if git := worktreeGitStatus(cwd); git != nil {
			out["git"] = git
		}
		// the terminal's status line, for the web bottom bar (session_env.go)
		if list := repoWorktrees(cwd); len(list) > 0 {
			out["worktrees"] = list
		}
		if repo, _, _ := gitRepoMeta(cwd); repo != "" {
			label := repo
			if alias := parseRepoAliases(repoAliasSpec())[repo]; alias != "" {
				label = alias
			}
			out["repo_label"] = label
		}
	}
	out["reference"] = sessionReferenceWithCwd(e, path, agent, cwd)
	if distro := wslDistroName(); distro != "" {
		out["wsl_distro"] = distro
	}
	if sid, chats := sessionChatsReply(a.ID); sid != "" {
		out["wd_session"], out["chats"] = sid, chats
	}
	if readOnly {
		out["read_only"] = true
		p := paneSnap[e.TmuxSocket+"|"+e.TmuxPane]
		if _, profileOK := recoverProfile(p, agent); path != "" && profileOK && canRecoverSession(e, p) {
			out["can_recover"] = true
			// dormant: the page shows 休眠中 and keeps the composer open; a
			// sent message resumes it (resumeDormantForSend), 恢复 too
			if p.dormant {
				out["dormant"] = true
				if p.dormantReason != "" {
					out["dormant_reason"] = p.dormantReason
				}
			}
		}
	} else if !e.RecoveredFromPin {
		out["focus"] = sessionFocusWithAttached(a.ID, e, paneAttached, paneAlive)
	}
	if e.ReplacedFrom != "" {
		rebindOutboxSession(e.ReplacedFrom, a.ID)
	}
	if !strings.HasPrefix(a.ID, "pending-") && e.TmuxPane != "" {
		if pendingIDs := recentPendingIDsForPane(recent, e.TmuxSocket, e.TmuxPane); len(pendingIDs) > 0 {
			rebindPendingOutboxForPane(e.TmuxPane, pendingIDs, a.ID)
		}
	}
	var agyPending *pendingCall
	var loadedTranscript *transcript
	var allMsgsForOutbox []chatMessage
	timing.add("meta_ms", time.Since(tMeta))
	tTranscript := time.Now()
	if path != "" {
		out["agent"] = agent
		if title := resolveSessionTitle(a.ID, path, agent); title != "" {
			out["title"] = title
		}
		if sub := resolveSessionSubtitle(a.ID, path, agent); sub != "" {
			out["subtitle"] = sub
		}
		if hist := resolveSessionTitleHistory(a.ID, path, agent); len(hist) > 0 {
			out["title_history"] = hist
		}
		if p, ok := adapterFor(agent).(planReader); ok {
			if plan := p.PendingPlan(path); plan != nil {
				// awaiting_approval only while attention is waiting — after
				// Ctrl+C the TUI is Ready but updates.jsonl may still lack
				// status=completed; keep excerpt, drop the sticky review card.
				if e.Status != "waiting" {
					if _, ok := plan["awaiting_approval"]; ok {
						delete(plan, "awaiting_approval")
						hostlog.Logf("session_prompt", "suppressed=plan_approval id=%s status=%s", a.ID, e.Status)
					}
				}
				if len(plan) > 0 {
					out["plan"] = plan
				}
			}
		}
		t, err := loadTranscript(path, agent)
		if err != nil {
			return nil, err
		}
		loadedTranscript = t
		e = settlePrecompute(settleClaudeAPIError(e, path, agent), t, agent)
		out["status"], out["running_kind"], out["ts"] = e.Status, e.RunningKind, e.TS
		if agent == "claude" && e.Status == "done" && claudeLatestTurnFailed(path) {
			out["turn_failed"] = true
		}
		if e.Status == "done" {
			delete(out, "turn_started")
		}
		if e.RunningKind != "compacting" {
			delete(out, "compact_started")
		}
		out["meta"] = sessionMetaWithPanePermission(e, path, agent, t, cwd, cmd, paneIndex, paneAlive, panePermission)
		transcriptsMu.Lock()
		total := len(t.messages)
		windowArgs := a
		if rev := messagesRevFor(agent); rev > 0 {
			windowArgs = a.forMessagesRev(rev)
			out["messages_rev"] = rev
			if (a.Since != nil || a.Before != nil) && windowArgs.Since == nil && windowArgs.Before == nil {
				hostlog.Logf("session_cursor", "id=%s agent=%s outcome=revision_reset", a.ID, agent)
			}
		}
		start, end, span := sessionWindowLogged(a.ID, agent, t.messages, windowArgs)
		out["messages"] = append([]chatMessage(nil), t.messages[start:end]...)
		if agent == "claude" && !readOnly {
			if s := claudeStreaming(path, e.Status, e.TurnStarted, t.messages, time.Now()); s != nil {
				out["streaming"] = s
			}
		}
		compactions, lastCompact := t.compactions()
		if e.TurnStarted > 0 && (e.Status == "running" || e.Status == "waiting") {
			out["turn_output"] = t.turnOutput(e.TurnStarted)
		}
		if rate := sessionTokenRateFor(e.SessionID, t); rate != nil {
			out["token_rate"] = rate
		}
		if e.Status == "waiting" && e.WaitingKind == "permission_prompt" {
			if p := pendingPermission(t.messages, planToolOf(agent)); p != nil {
				out["permission"] = p
			}
		} else if agent == "agy" {
			agyPending = pendingPermission(t.messages, "")
		}
		modeSnap := &transcript{mode: t.mode, modeAt: t.modeAt}
		usage := t.usage
		// the page refetches session.skills when this changes
		if rev := skillsRev(t.skills); rev != "" {
			out["skills_rev"] = rev
		}
		// what each background task is: the call that started it
		bg := backgroundOf(e)
		fromHook := len(bg)
		if len(t.runs) > 0 && agent == "claude" && paneAlive && !readOnly {
			// after the turn the hook's list says which shells still run
			midTurn := (e.Status == "running" || e.Status == "waiting") && e.RunningKind != "background"
			proc, _ := findAgentProcess(paneSnap[e.TmuxSocket+"|"+e.TmuxPane].pid, agent)
			bg = withLiveTasks(bg, t.liveTasks(midTurn, proc.Started, time.Now()))
		}
		detail := dropExited(enrichBackground(bg, t, e.SessionID), fromHook)
		logLiveTasks(a.ID, detail)
		out["background"] = detail
		if hasUnsettledOutbox(a.ID) {
			allMsgsForOutbox = append([]chatMessage(nil), t.messages...)
		}
		transcriptsMu.Unlock()
		if mode := resolveSessionMode(e, agent, paneAlive, panePermission, modeSnap); mode != "" {
			out["mode"] = mode
		}
		out["total"] = total
		out["start"] = start
		out["span"] = span
		if compactions > 0 {
			// the phone pages back to here by default; earlier is pre-compaction history
			out["compacted_at"] = lastCompact
			out["compactions"] = compactions
		}
		if agent == "grok" {
			model, effort := grokSummaryModel(path)
			if model != "" {
				usage.Model = model
			}
			usage.Effort = effort
		}
		if usage.Model == "" && agent == "agy" {
			usage.Model = agyDefaultModel()
		}
		if usage.ContextLimit == 0 {
			usage.ContextLimit = contextLimit(usage.Model)
		}
		if a := adapterFor(agent); a != nil {
			out["capabilities"] = capabilitiesOf(a)
		}
		if agent == "claude" {
			// what its subagents (Agent tool, forked skills) are doing
			out["subagents"] = subagentsOf(path)
		}
		if lr, ok := adapterFor(agent).(limitsReader); ok {
			lr.ApplySessionStatus(e.SessionID, &usage)
			if limits := lr.AccountLimits(usage.Model); limits != nil {
				out["account"] = limits
			}
		}
		out["usage"] = usage
	} else {
		out["meta"] = sessionMetaWithPanePermission(e, path, agent, nil, cwd, cmd, paneIndex, paneAlive, panePermission)
	}
	timing.add("transcript_ms", time.Since(tTranscript))
	// Always include the outbox field once the detail is authoritative. An
	// explicit empty list lets the browser discard optimistic bubbles left
	// behind by a restarted process instead of treating them as live sends.
	outbox := reconcileSessionOutbox(a.ID, allMsgsForOutbox, e.Busy(), time.Now().UnixMilli())
	if outbox == nil {
		outbox = []sentRecord{}
	}
	out["outbox"] = outbox
	if deferred, deferredErr := deferredSnapshotWithReplaced(a.ID, deferredPredecessors(a.ID, e, recent), sessionChatSet(a.ID)); deferredErr == nil {
		out["deferred"] = deferred
	} else {
		out["deferred"] = []deferredMessage{}
		out["deferred_error"] = deferredErr.Error()
	}
	if readOnly {
		return out, nil
	}
	tScreen := time.Now()
	screen, err := tmux.Command(e.TmuxSocket, "capture-pane", "-p", "-J", "-t", e.TmuxPane, "-S", "-60").Output()
	timing.add("screen_ms", time.Since(tScreen))
	if err == nil {
		trimmed := strings.TrimRight(string(screen), "\n ")
		out["screen"] = trimmed
		if agent == "agy" && applyAgyScreenPermission(out, agyPending, trimmed) {
			e.Status = "waiting"
			e.WaitingKind = "permission_prompt"
			out["meta"] = sessionMetaWithPanePermission(e, path, agent, loadedTranscript, cwd, cmd, paneIndex, paneAlive, panePermission)
		}
	}
	if r, ok := adapterFor(agent).(askReader); ok && path != "" {
		if el := r.PendingAsk(path, string(screen)); el != nil {
			// Same gate as Claude permission: disk may still show an Ask after
			// mid-turn abort; only surface it while attention is waiting.
			if e.Status == "waiting" {
				out["elicitation"] = el
			} else {
				hostlog.Logf("session_prompt", "suppressed=elicitation id=%s status=%s", a.ID, e.Status)
			}
		}
	}
	return out, nil
}
