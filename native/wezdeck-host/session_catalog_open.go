package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type catalogOpenJob struct {
	Job       string `json:"job"`
	Stage     string `json:"stage"` // starting | done | failed
	SessionID string `json:"session_id,omitempty"`
	Pane      string `json:"pane,omitempty"`
	Error     string `json:"error,omitempty"`
	CreatedAt int64  `json:"created_at"`
}

var catalogOpenJobs struct {
	sync.Mutex
	items map[string]catalogOpenJob
}

func setCatalogOpenJob(id string, change func(*catalogOpenJob)) {
	catalogOpenJobs.Lock()
	defer catalogOpenJobs.Unlock()
	job := catalogOpenJobs.items[id]
	change(&job)
	catalogOpenJobs.items[id] = job
}

func startCatalogOpen(args json.RawMessage) (any, error) {
	var request struct {
		Key string `json:"key"`
		// Fork: continue this earlier chat in a new session (session_fork.go)
		Fork bool `json:"fork"`
	}
	if json.Unmarshal(args, &request) != nil || len(request.Key) > 120 {
		return nil, errors.New("session.open: bad arguments")
	}
	entry, err := catalogEntryForKey(request.Key)
	if err != nil {
		return nil, err
	}
	live, err := liveSessions()
	if err != nil {
		return nil, err
	}
	// also when a later chat of its session runs (after /clear): a second
	// agent in that worktree would be refused by agent-worktree-guard.sh
	_, open := catalogEntrySession(entry, live)
	if request.Fork && !catalogEntryCanFork(entry, open, live) {
		return nil, errors.New("session.open: this conversation cannot be continued in a new session")
	}
	if open && !request.Fork {
		hostlog.Logf("session_open", "id=%s outcome=already_open", entry.ID)
		return map[string]any{"v": 1, "ok": true, "session_id": entry.ID, "open": true}, nil
	}
	if err := validateNewSessionAgent(entry.Profile, false); err != nil {
		return nil, fmt.Errorf("session.open: %w", err)
	}
	// a fork leaves this worktree alone, and creating its checkout takes the
	// repository's lock — the same one when the chat ran in the primary tree
	unlock := func() {}
	if !request.Fork {
		if unlock, err = lockSessionWorktree(entry.Worktree); err != nil {
			return nil, err
		}
	}
	job := catalogOpenJob{Job: newDiagID(), Stage: "starting", CreatedAt: time.Now().UnixMilli()}
	catalogOpenJobs.Lock()
	if catalogOpenJobs.items == nil {
		catalogOpenJobs.items = map[string]catalogOpenJob{}
	}
	for id, prior := range catalogOpenJobs.items {
		if time.Since(time.UnixMilli(prior.CreatedAt)) > time.Hour {
			delete(catalogOpenJobs.items, id)
		}
	}
	catalogOpenJobs.items[job.Job] = job
	catalogOpenJobs.Unlock()
	go func() {
		defer unlock()
		started := time.Now()
		id, pane, err := entry.ID, "", error(nil)
		if request.Fork {
			id, pane, err = forkCatalogEntry(entry)
		} else {
			pane, err = openCatalogEntry(entry)
		}
		setCatalogOpenJob(job.Job, func(j *catalogOpenJob) {
			if err != nil {
				j.Stage, j.Error = "failed", strutil.Clip(err.Error(), 300)
			} else {
				j.Stage, j.SessionID, j.Pane = "done", id, pane
			}
		})
		hostlog.Logf("session_open", "id=%s fork=%t profile=%s outcome=%s pane=%s ms=%d error=%q",
			entry.ID, request.Fork, entry.Profile, map[bool]string{true: "failed", false: "ready"}[err != nil],
			pane, time.Since(started).Milliseconds(), hostlog.ErrText(err))
	}()
	return map[string]any{"v": 1, "ok": true, "job": job.Job}, nil
}

func catalogOpenStatus(args json.RawMessage) (any, error) {
	var request struct {
		Job string `json:"job"`
	}
	if json.Unmarshal(args, &request) != nil || len(request.Job) > 100 {
		return nil, errors.New("session.open.job: bad arguments")
	}
	catalogOpenJobs.Lock()
	job, ok := catalogOpenJobs.items[request.Job]
	catalogOpenJobs.Unlock()
	if !ok {
		return nil, errors.New("session.open.job: job not found")
	}
	return map[string]any{"v": 1, "ok": true, "job": job}, nil
}

func catalogAnchor(entry catalogEntry, live map[string]attention.Entry) (attention.Entry, bool) {
	for _, source := range live {
		_, cwd, cmd, _, _, alive := paneState(source)
		if !alive || !isAgentPane(cmd, source) {
			continue
		}
		_, _, tree := gitRepoMeta(cwd)
		if tree == entry.Worktree {
			return source, true
		}
	}
	return attention.Entry{}, false
}

func catalogDefaultSocket() string {
	if socket := os.Getenv("WEZDECK_TMUX_SOCKET"); socket != "" {
		return socket
	}
	return fmt.Sprintf("/tmp/tmux-%d/default", os.Getuid())
}

func openCatalogEntry(entry catalogEntry) (string, error) {
	if err := catalogEntryValid(entry); err != nil {
		return "", err
	}
	if _, err := os.Stat(entry.Worktree); os.IsNotExist(err) {
		if err := restoreArchivedCheckout(entry); err != nil {
			return "", err
		}
		if err := catalogEntryValid(entry); err != nil {
			return "", err
		}
	}
	live, err := liveSessions()
	if err != nil {
		return "", err
	}
	if historyTargetOpen(entry.ID, entry.Cwd, entry.Profile, live) {
		return live[entry.ID].TmuxPane, nil
	}
	launcher := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-launcher.sh")
	if testLauncher := os.Getenv("WEZDECK_SESSION_SWITCH_LAUNCHER"); testLauncher != "" {
		launcher = testLauncher
	}
	anchor, anchored := catalogAnchor(entry, live)
	socket := anchor.TmuxSocket
	if !anchored {
		socket = catalogDefaultSocket()
	}
	name := filepath.Base(entry.Worktree) + "-" + entry.Profile + "-resume"
	// a Web pane (WEZDECK_WEB_AGENT_PANE): when the launcher fails,
	// pane-exit-keep.sh closes it and keeps its last message for the ready
	// wait, instead of a login shell the wait would watch to the limit
	argv := []string{"new-session", "-d", "-P", "-F", "#{pane_id}",
		"-s", "wezdeck-history-" + newDiagID(), "-n", name, "-c", entry.Cwd,
		"-e", "WEZDECK_RESUME_SESSION_ID=" + entry.ID, "-e", "WEZDECK_WEB_AGENT_PANE=1",
		"bash", launcher, entry.Profile}
	if anchored {
		out, err := tmux.Command(socket, "display-message", "-p", "-t", anchor.TmuxPane, "#{session_id}").Output()
		if err != nil {
			return "", fmt.Errorf("session.open: source tmux session disappeared: %w", err)
		}
		argv = []string{"new-window", "-d", "-P", "-F", "#{pane_id}",
			"-t", strings.TrimSpace(string(out)) + ":", "-n", name, "-c", entry.Cwd,
			"-e", "WEZDECK_RESUME_SESSION_ID=" + entry.ID, "-e", "WEZDECK_WEB_AGENT_PANE=1",
			"bash", launcher, entry.Profile}
	}
	out, err := tmux.Command(socket, argv...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("session.open: launch failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	pane := strings.TrimSpace(string(out))
	launched := time.Now()
	keep := false
	defer func() {
		if !keep {
			_ = tmux.Command(socket, "kill-window", "-t", pane).Run()
		}
	}()
	sessionName, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{session_name}").Output()
	if err != nil {
		return "", fmt.Errorf("session.open: %w", paneClosedError(pane, launched))
	}
	anchor.TmuxSocket, anchor.TmuxSession = socket, strings.TrimSpace(string(sessionName))
	anchor.TmuxPane, anchor.AgentName = pane, entry.Agent
	_ = tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:"+entry.Profile).Run()
	_ = tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_agent_profile", entry.Profile).Run()
	_ = tmux.Command(socket, "set-window-option", "-t", pane, "@wezterm_window_agent_profile", entry.Profile).Run()
	ready, readyErr := waitSwitchedAgentReady(socket, pane, entry.Profile)
	_, cwd, cmd, _, profile, alive := paneState(anchor)
	if readyErr != nil {
		return "", fmt.Errorf("session.open: resumed agent did not become ready: %w", readyErr)
	}
	if !alive || !ready.HasAgent || cwd != entry.Cwd ||
		profile != entry.Profile || !isAgentPane(cmd, anchor) {
		return "", errors.New("session.open: resumed agent did not become ready")
	}
	if err := catalogEntryValid(entry); err != nil {
		return "", err
	}
	if err := recordSwitchedConversation(entry.ID, anchor, pane, entry.Profile); err != nil {
		return "", err
	}
	if archived, ok := readSessionArchive(entry.ID); ok && archived.ArchivedAt > 0 {
		if err := os.Remove(closedSessionMarker(entry.ID)); err != nil {
			return "", fmt.Errorf("session.open: restore archive marker: %w", err)
		}
	}
	keep = true
	return pane, nil
}
