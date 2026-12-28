package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/proc"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

// Resolve the checkout from a live session. The browser never supplies a
// filesystem path, socket, or terminal command.
func sessionGroupTarget(id string) (attention.Entry, string, string, error) {
	entry, cwd, err := sessionAgentPane(id)
	if err != nil {
		return attention.Entry{}, "", "", err
	}
	_, repo, tree := gitRepoMeta(cwd)
	if repo == "" || tree == "" {
		return attention.Entry{}, "", "", errors.New("session checkout unavailable")
	}
	return entry, repo, tree, nil
}

// sessionAgentPane: the live session and its pane's cwd, while its own agent
// still runs there.
func sessionAgentPane(id string) (attention.Entry, string, error) {
	if !attention.SessionIDPattern.MatchString(id) {
		return attention.Entry{}, "", errors.New("invalid session id")
	}
	entries, err := liveSessions()
	if err != nil {
		return attention.Entry{}, "", err
	}
	entry, ok := entries[id]
	if !ok || entry.RestartPending {
		return attention.Entry{}, "", errors.New("session not found")
	}
	_, cwd, command, _, profile, alive := paneState(entry)
	if !alive || !isAgentPane(command, entry) || !paneOwnsSessionAgent(command, profile, entry.AgentName) {
		return attention.Entry{}, "", errors.New("the session no longer owns its pane")
	}
	return entry, cwd, nil
}

// Auto dormancy ends the agent and leaves its pane on a shell marked
// @wezdeck_dormant, still pinned to the session until a send resumes it. The
// pane and checkout remain the session's own, so archiving must close them
// rather than refuse because no agent process runs there.
func dormantSessionTarget(id string) (attention.Entry, string, string, bool) {
	entries, err := liveSessions()
	if err != nil {
		return attention.Entry{}, "", "", false
	}
	entry, ok := entries[id]
	if !ok || entry.RestartPending || entry.TmuxPane == "" {
		return attention.Entry{}, "", "", false
	}
	out, err := tmux.Command(entry.TmuxSocket, "display-message", "-p", "-t", entry.TmuxPane,
		"#{pane_id}\t#{@wezdeck_dormant}\t#{@wezterm_agent_session_id}\t#{pane_current_path}").Output()
	parts := strings.Split(strings.TrimRight(string(out), "\r\n"), "\t")
	if err != nil || len(parts) != 4 || parts[0] != entry.TmuxPane || parts[1] != "1" || parts[2] != id ||
		paneHasAgentProcess(entry.TmuxSocket, entry.TmuxPane) {
		return attention.Entry{}, "", "", false
	}
	_, repo, tree, _ := sessionCheckoutMeta(parts[3])
	if repo == "" || tree == "" {
		return attention.Entry{}, "", "", false
	}
	return entry, repo, tree, true
}

func sessionDeleteTarget(id string) (attention.Entry, string, string, bool, error) {
	entry, cwd, err := sessionAgentPane(id)
	if err == nil {
		// a deleted checkout must not keep its session from being archived
		_, repo, tree, _ := sessionCheckoutMeta(cwd)
		if repo == "" || tree == "" {
			return attention.Entry{}, "", "", false, errors.New("session checkout unavailable")
		}
		return entry, repo, tree, false, nil
	}
	if entry, repo, tree, ok := dormantSessionTarget(id); ok {
		return entry, repo, tree, true, nil
	}
	return attention.Entry{}, "", "", false, err
}

func startGroupedSession(id, agent, prompt, groupName string) (any, error) {
	return startGroupedSessionWithDebug(id, agent, prompt, groupName, false)
}

func startGroupedSessionWithDebug(id, agent, prompt, groupName string, debugUnavailable bool) (any, error) {
	return startGroupedSessionWithAttachments(id, agent, prompt, groupName, nil, debugUnavailable)
}

func startGroupedSessionWithAttachments(id, agent, prompt, groupName string, attachments []string, debugUnavailable bool) (any, error) {
	entry, repo, tree, err := sessionGroupTarget(id)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	outboxRec, _ := outboxRecordStart(sentRecord{
		Kind:        "session_new",
		RepoKey:     repo,
		RepoLabel:   repoLabelFor(repo),
		Worktree:    tree,
		Agent:       profileFamily(agent),
		Text:        prompt,
		Attachments: attachments,
		Status:      "pasting",
	})
	job := &newSessionJob{
		ID:           newDiagID(),
		Stage:        "creating",
		Repo:         repo,
		RepoLabel:    repoLabelFor(repo),
		AgentProfile: agent,
		Prompt:       prompt,
		GroupName:    groupName,
		AnchorID:     id,
		CreatedAt:    now.UnixMilli(),
		Worktree:     tree,
		Mode:         "group",
		at:           now,
		outboxID:     outboxRec.ID,
	}
	// The anchor's checkout is only read (its commit); the member gets its
	// own, under the repository's creation lock (createGroupCheckout). Holding
	// the anchor's lock too would deadlock when the anchor is the primary
	// checkout, whose lock is the repository's.
	newJobsMu.Lock()
	for existingID, existing := range newJobs {
		if time.Since(existing.at) > time.Hour {
			delete(newJobs, existingID)
		}
	}
	newJobs[job.ID] = job
	newJobsMu.Unlock()
	go func() {
		started := time.Now()
		tel := newSessionTelemetry{Stage: "window"}
		err := runGroupedSessionWithTelemetry(job.ID, id, entry, repo, tree, agent, prompt, groupName, debugUnavailable, &tel)
		tel.TotalMS = time.Since(started).Milliseconds()
		if err != nil {
			setJob(job.ID, func(j *newSessionJob) {
				j.Stage, j.Error, j.finishedAt = "failed", strutil.Clip(err.Error(), 300), time.Now()
			})
			if oid := jobOutboxID(job.ID); oid != "" {
				_, _ = outboxUpdate(oid, func(r *sentRecord) {
					r.Status = "failed"
					r.Error = strutil.Clip(err.Error(), 300)
					if tel.Pane != "" {
						r.Pane = tel.Pane
					}
				})
			}
		}
		hostlog.Logf("session_group_new",
			"job=%s agent=%q ok=%t stage=%s pane=%q cmd=%q session_id=%q worktree=%q ready_ms=%d ready_reason=%q banner_seen=%t trust_ms=%d paste_ms=%d wait_id_ms=%d nudges=%d total_ms=%d err=%q",
			job.ID, agent, err == nil, tel.Stage, tel.Pane, tel.Command, tel.SessionID, tree,
			tel.ReadyMS, tel.ReadyReason, tel.BannerSeen, tel.TrustMS, tel.PasteMS, tel.WaitIDMS,
			tel.Nudges, tel.TotalMS, hostlog.ErrText(err))
	}()
	return map[string]any{"v": 1, "ok": true, "job": job.ID}, nil
}

// Local Runtime and the relay are separate processes. Use the same lock
// across both so cleanup cannot race a Web start routed through the other.
func lockSessionWorktree(tree string) (func(), error) {
	dir := attention.File() + ".worktree-locks"
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, fmt.Sprintf("%x", sha256.Sum256([]byte(tree))))
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("cannot reserve the worktree: %w", err)
	}
	return func() { _ = file.Close() }, nil
}

func releaseSessionWorktree(tree string) {
	newJobsMu.Lock()
	delete(reusing, tree)
	newJobsMu.Unlock()
}

func runGroupedSessionWithTelemetry(jobID, anchorID string, anchor attention.Entry, repo, tree, agent, prompt, groupName string, debugUnavailable bool, tel *newSessionTelemetry) error {
	current, _, checkout, err := sessionGroupTarget(anchorID)
	if err != nil || checkout != tree || current.TmuxPane != anchor.TmuxPane || current.TmuxSocket != anchor.TmuxSocket {
		return errors.New("the source session changed before launch")
	}
	// the new member's own checkout, from the anchor's commit
	groupName = anchorGroupName(repo, tree, groupName)
	nameAnchorGroup(repo, tree, groupName)
	setJob(jobID, func(j *newSessionJob) { j.Stage = "worktree" })
	member, err := createGroupCheckout(repo, tree, groupName)
	if err != nil {
		return err
	}
	tree = member
	setJob(jobID, func(j *newSessionJob) { j.Worktree = member })
	// A detached sibling window preserves the existing window layout and focus.
	session, err := tmux.Command(anchor.TmuxSocket, "display-message", "-p", "-t", anchor.TmuxPane, "#{session_id}").Output()
	if err != nil {
		return fmt.Errorf("resolve the source tmux session: %w", err)
	}
	launcher := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-launcher.sh")
	launchEnv := []string{"-e", "WEZDECK_FORCE_FRESH_SESSION=1", "-e", "WEZDECK_WEB_AGENT_PANE=1"}
	if debugUnavailable {
		launchEnv = append(launchEnv, "-e", "WEZDECK_DEBUG_UNAVAILABLE_AGENT=1")
	}
	argv := []string{"new-window", "-d", "-P", "-F", "#{pane_id}",
		"-t", strings.TrimSpace(string(session)) + ":", "-n", filepath.Base(tree) + "-" + agent, "-c", tree,
	}
	argv = append(argv, launchEnv...)
	argv = append(argv, "bash", launcher, agent)
	out, err := tmux.Command(anchor.TmuxSocket, argv...).Output()
	if err != nil {
		return fmt.Errorf("start an agent in the worktree: %w", err)
	}
	pane := strings.TrimSpace(string(out))
	_ = tmux.Command(anchor.TmuxSocket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:"+agent).Run()
	_ = tmux.Command(anchor.TmuxSocket, "set-option", "-p", "-t", pane, "@wezdeck_web_agent_pane", "1").Run()
	_ = tmux.Command(anchor.TmuxSocket, "set-window-option", "-t", pane, "@wezterm_window_agent_profile", agent).Run()
	if debugUnavailable {
		_ = tmux.Command(anchor.TmuxSocket, "set-option", "-p", "-t", pane, "@wezdeck_debug_unavailable", "1").Run()
		_ = tmux.Command(anchor.TmuxSocket, "set-window-option", "-t", pane, "@wezdeck_debug_unavailable", "1").Run()
	}
	tel.Pane = pane
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	setJob(jobID, func(j *newSessionJob) { j.Stage = "starting" })
	return sendNewSessionPromptWithTelemetry(ctx, jobID, anchor.TmuxSocket, pane, prompt, func() string { return "" }, tel)
}

func deleteGroupedSession(args json.RawMessage) (any, error) {
	var request struct {
		ID             string `json:"id"`
		Confirm        bool   `json:"confirm"`
		Force          bool   `json:"force"`
		KeepWorktree   bool   `json:"keep_worktree"`
		DiscardTree    bool   `json:"discard_worktree"`
		ExpectedHead   string `json:"expected_head"`
		ExpectedStatus string `json:"expected_status"`
		// 处理完's recycle: act only when the checkout can go, never just
		// close the agent (session_inbox_recycle.go)
		OnlyIfRemovable bool `json:"only_if_removable"`
	}
	if json.Unmarshal(args, &request) != nil || !request.Confirm {
		return nil, errors.New("session.delete requires confirmation")
	}
	if request.Force {
		return nil, errors.New("force delete is no longer supported; remove the worktree separately")
	}
	if request.KeepWorktree && request.DiscardTree {
		return nil, errors.New("choose whether to keep or remove the worktree")
	}
	if request.DiscardTree && (request.ExpectedHead == "" || request.ExpectedStatus == "") {
		return nil, errors.New("removing a worktree requires the reviewed HEAD and file state")
	}
	checkStarted := time.Now()
	phases := newPhaseTimer()
	entry, repo, tree, dormant, err := sessionDeleteTarget(request.ID)
	if err != nil {
		return closeAbandonedSession(request.ID, err)
	}
	unlock, err := lockSessionWorktree(tree)
	if err != nil {
		return nil, err
	}
	defer unlock()
	newJobsMu.Lock()
	if reusing[tree] != "" {
		newJobsMu.Unlock()
		return nil, errors.New("another operation is using this worktree")
	}
	reusing[tree] = request.ID
	newJobsMu.Unlock()
	defer releaseSessionWorktree(tree)
	phases.mark("target")

	gone := pathGone(tree)
	if gone && (request.DiscardTree || request.OnlyIfRemovable) {
		if request.OnlyIfRemovable {
			return recycleSkipped(request.ID, "checkout_gone"), nil
		}
		return nil, errors.New("the worktree is already gone")
	}
	if !pathGone(repo) {
		if err := rememberSessionRepo(repo); err != nil {
			hostlog.Logf("session_repo_remember", "repo=%q outcome=failed err=%q", repo, err)
		}
	}
	// A pane can now host a different conversation even while the old row
	// remains active in attention.json. Never kill the new conversation.
	pinned, err := sessionPanePin(entry)
	if err != nil {
		return nil, err
	}
	if pinned != "" && pinned != request.ID && pinned != entry.ReplacedFrom {
		if request.OnlyIfRemovable {
			return recycleSkipped(request.ID, "pane_reused"), nil
		}
		if err := markSessionArchived(request.ID, repo, tree); err != nil {
			return nil, err
		}
		forgetClosedAttention(entry)
		hostlog.Logf("session_delete", "id=%s worktree=%q outcome=archive_only reason=pane_reused", request.ID, tree)
		return map[string]any{"v": 1, "ok": true, "worktree_outcome": "archive_only"}, nil
	}

	// guardSession gates text sent to a running agent; a dormant pane has
	// none, and sessionDeleteTarget already proved it still holds the pin
	if !dormant {
		if _, err := guardSession(request.ID); err != nil {
			return nil, err
		}
	}
	current, _, checkout, _, err := sessionDeleteTarget(request.ID)
	if err != nil || checkout != tree || current.TmuxPane != entry.TmuxPane || current.TmuxSocket != entry.TmuxSocket {
		return nil, errors.New("the pane changed before deletion")
	}
	pinned, err = sessionPanePin(entry)
	if err != nil {
		return nil, err
	}
	if pinned != "" && pinned != request.ID && pinned != entry.ReplacedFrom {
		return nil, errors.New("the pane is pinned to another session")
	}
	phases.mark("guard")
	if request.OnlyIfRemovable {
		if reason := recycleBlocker(request.ID, current, repo, tree); reason != "" {
			return recycleSkipped(request.ID, reason), nil
		}
	}
	var before closedCheckoutSnapshot
	safety := ""
	if !request.KeepWorktree && !gone {
		safety = closedSessionCheckoutSafety(request.ID, repo, tree)
		phases.mark("safety")
	}
	if safety == "ready" {
		usage, usageErr := checkoutOtherPanes(entry, tree)
		phases.mark("panes")
		if usageErr == nil && !usage.blockingPane && usage.idleShell == "" {
			before, err = snapshotClosedCheckout(tree)
			phases.mark("snapshot")
			if err != nil {
				if request.DiscardTree {
					return nil, err
				}
				hostlog.Logf("session_delete", "id=%s worktree=%q outcome=needs_confirmation reason=unverified can_discard=false check_ms=%d %s",
					request.ID, tree, time.Since(checkStarted).Milliseconds(), phases)
				return map[string]any{"v": 1, "ok": true, "needs_confirmation": true,
					"worktree": tree, "reason": "unverified", "can_discard": false}, nil
			}
			if request.DiscardTree {
				if before.Head != request.ExpectedHead || before.Status != request.ExpectedStatus {
					return nil, errors.New("the worktree changed; review it before removing")
				}
			} else if before.State != "idle" {
				reason := before.State
				if reason != "dirty" && reason != "undelivered" {
					reason = "unverified"
				}
				hostlog.Logf("session_delete", "id=%s worktree=%q outcome=needs_confirmation reason=%s can_discard=true check_ms=%d %s",
					request.ID, tree, reason, time.Since(checkStarted).Milliseconds(), phases)
				return map[string]any{"v": 1, "ok": true, "needs_confirmation": true,
					"worktree": tree, "reason": reason, "can_discard": true,
					"expected_head": before.Head, "expected_status": before.Status}, nil
			}
		} else if request.DiscardTree {
			return nil, errors.New("another pane still uses this worktree")
		}
	} else if request.DiscardTree {
		return nil, errors.New("this worktree is not eligible for removal")
	}
	if request.DiscardTree && before.Head == "" {
		return nil, errors.New("cannot verify the worktree before removal")
	}
	if err := markSessionArchived(request.ID, repo, tree); err != nil {
		return nil, err
	}
	if err := tmux.Command(entry.TmuxSocket, "kill-pane", "-t", entry.TmuxPane).Run(); err != nil {
		_ = os.Remove(closedSessionMarker(request.ID))
		return nil, fmt.Errorf("close session pane: %w", err)
	}
	phases.mark("kill")
	started := time.Now()
	reclaim := "kept"
	switch {
	case gone:
		reclaim = "checkout_gone"
	case request.DiscardTree:
		waitForWorktreeRelease(tree, 2*time.Second)
		phases.mark("release_wait")
		if after, err := snapshotClosedCheckout(tree); err != nil || after.Head != before.Head || after.Status != before.Status {
			reclaim = "changed"
		} else if reason := closedSessionCheckoutSafety(request.ID, repo, tree); reason != "ready" {
			reclaim = reason
		} else {
			phases.mark("recheck")
			reclaim = reclaimSessionWorktreeTimed(repo, tree, true, phases)
		}
	case !request.KeepWorktree:
		reclaim = reclaimClosedSessionWorktreeTimed(request.ID, repo, tree, phases)
	}
	outcome := "archived"
	if reclaim == "removed" {
		outcome = "removed"
	}
	hostlog.Logf("session_delete", "id=%s worktree=%q outcome=%s reclaim=%s reclaim_ms=%d dormant=%t duration_ms=%d %s",
		request.ID, tree, outcome, reclaim, time.Since(started).Milliseconds(), dormant,
		time.Since(checkStarted).Milliseconds(), phases)
	return map[string]any{"v": 1, "ok": true, "worktree_outcome": outcome, "worktree_reason": reclaim}, nil
}

// Crashes can leave a card on a vanished socket; an exited agent can leave a
// shell pane pinned to its old conversation. Neither case has an agent to kill.
func closeAbandonedSession(id string, originalErr error) (any, error) {
	active, recent, err := attention.Read()
	if err != nil {
		return nil, originalErr
	}
	entry, ok := active[id]
	store := currentSessionStore()
	if !ok && !isPendingSessionID(id) && savedSessionIDs(storePins(store), storeAnnotations(store))[id] {
		if _, path, _, _ := savedSessionTranscript(id, recent); path != "" {
			if err := markSessionArchived(id, "", ""); err != nil {
				return nil, err
			}
			hostlog.Logf("session_delete", "id=%s outcome=archive_only reason=saved_history", id)
			return map[string]any{"v": 1, "ok": true, "worktree_outcome": "archive_only"}, nil
		}
	}
	if !ok {
		for _, item := range recent {
			if item.SessionID == id {
				entry, ok = item.Entry, true
				break
			}
		}
	}
	if !ok || entry.TmuxPane == "" {
		return nil, originalErr
	}
	if entry.TmuxSocket == "" {
		return nil, originalErr
	}
	closedReason := "orphaned_pane"
	if _, err := os.Stat(entry.TmuxSocket); !os.IsNotExist(err) {
		_, cwd, command, _, _, alive := paneState(entry)
		if !alive {
			return nil, originalErr
		}
		pinned, err := sessionPanePin(entry)
		if err != nil || (isAgentPane(command, entry) && (pinned == id || pinned == "")) {
			return nil, originalErr
		}
		if pinned == id {
			cmd := exec.Command("bash", "-c", `source "$1"; agent_session_forget_typed_id "$2" "$3" "$4"`,
				"bash", filepath.Join(wezrepo.Root(), "scripts/runtime/agent-session-resolve.sh"), id, entry.TmuxPane, cwd)
			cmd.Env = append(os.Environ(), "TMUX="+entry.TmuxSocket+",0,0")
			if out, err := cmd.CombinedOutput(); err != nil {
				return nil, fmt.Errorf("clear abandoned session pin: %v: %s", err, strutil.Clip(strings.TrimSpace(string(out)), 160))
			}
		}
		closedReason = "pane_reused"
	}
	if err := markSessionArchived(id, "", ""); err != nil {
		return nil, err
	}
	if _, live := active[id]; live {
		forgetClosedAttention(entry)
	}
	hostlog.Logf("session_delete", "id=%s outcome=archive_only reason=%s", id, closedReason)
	return map[string]any{"v": 1, "ok": true, "worktree_outcome": "archive_only"}, nil
}

func forgetClosedAttention(entry attention.Entry) {
	cmd := exec.Command("bash", filepath.Join(wezrepo.Root(), "scripts/runtime/attention-jump.sh"),
		"--forget", entry.SessionID, "--only-if-ts", strconv.FormatInt(entry.TS, 10))
	cmd.Env = attention.ScriptEnv(os.Environ())
	out, err := cmd.CombinedOutput()
	if err != nil {
		hostlog.Logf("session_delete", "id=%s outcome=archive_only attention_forget_error=%q", entry.SessionID, strutil.Clip(strings.TrimSpace(string(out)), 160))
	} else if outcome, detail := forgetOutcome(string(out)); outcome != "removed" {
		hostlog.Logf("session_delete", "id=%s outcome=archive_only attention_forget=%s %s", entry.SessionID, outcome, detail)
	}
}

func sessionPanePin(entry attention.Entry) (string, error) {
	pin, err := tmux.Command(entry.TmuxSocket, "display-message", "-p", "-t", entry.TmuxPane, "#{@wezterm_agent_session_id}").Output()
	if err != nil {
		return "", errors.New("cannot verify the session pane")
	}
	return strings.TrimSpace(string(pin)), nil
}

func markSessionClosed(id string) error {
	marker := closedSessionMarker(id)
	if err := os.MkdirAll(filepath.Dir(marker), 0700); err != nil {
		return err
	}
	return os.WriteFile(marker, nil, 0600)
}

type sessionArchiveMarker struct {
	Version    int    `json:"version"`
	ArchivedAt int64  `json:"archived_at_ms"`
	Repo       string `json:"repo,omitempty"`
	Worktree   string `json:"worktree,omitempty"`
}

const sessionArchivePeriod = 30 * 24 * time.Hour

func markSessionArchived(id, repo, tree string) error {
	if !attention.SessionIDPattern.MatchString(id) {
		return errors.New("invalid session id")
	}
	marker := closedSessionMarker(id)
	if err := os.MkdirAll(filepath.Dir(marker), 0700); err != nil {
		return err
	}
	body, err := json.Marshal(sessionArchiveMarker{Version: 1, ArchivedAt: time.Now().UnixMilli(), Repo: repo, Worktree: tree})
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(marker), ".archive-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err := file.Chmod(0600); err != nil {
		_ = file.Close()
		return err
	}
	if _, err := file.Write(body); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), marker)
}

func readSessionArchive(id string) (sessionArchiveMarker, bool) {
	if !attention.SessionIDPattern.MatchString(id) {
		return sessionArchiveMarker{}, false
	}
	body, err := os.ReadFile(closedSessionMarker(id))
	var marker sessionArchiveMarker
	if err != nil || json.Unmarshal(body, &marker) != nil || marker.Version != 1 || marker.ArchivedAt <= 0 {
		return sessionArchiveMarker{}, false
	}
	return marker, true
}

func sessionArchiveAvailable(id string, now time.Time) bool {
	marker, ok := readSessionArchive(id)
	return ok && marker.available(now)
}

func (m sessionArchiveMarker) available(now time.Time) bool {
	age := now.Sub(time.UnixMilli(m.ArchivedAt))
	return age >= 0 && age < sessionArchivePeriod
}

func closedSessionMarker(id string) string {
	return filepath.Join(attention.File()+".closed-sessions", id)
}

func closedSessionsSet() map[string]bool {
	entries, err := os.ReadDir(attention.File() + ".closed-sessions")
	if err != nil || len(entries) == 0 {
		return nil
	}
	out := make(map[string]bool, len(entries))
	for _, entry := range entries {
		out[entry.Name()] = true
	}
	return out
}

func sessionWasClosed(id string) bool {
	if !attention.SessionIDPattern.MatchString(id) {
		return false
	}
	_, err := os.Stat(closedSessionMarker(id))
	return err == nil
}

type checkoutPaneUsage struct {
	otherAgent   bool
	blockingPane bool
	idleShell    string
	targetWindow string
}

func checkoutOtherPanes(target attention.Entry, tree string) (checkoutPaneUsage, error) {
	var usage checkoutPaneUsage
	entries, err := liveSessions()
	if err != nil {
		return usage, err
	}
	window, err := tmux.Command(target.TmuxSocket, "display-message", "-p", "-t", target.TmuxPane, "#{window_id}").Output()
	if err != nil {
		return usage, errors.New("cannot verify the session window")
	}
	usage.targetWindow = strings.TrimSpace(string(window))
	// the target's server first: an entry without a socket reaches the same
	// default server again, and the target's own pane then counted as another
	// agent's — no checkout could be recycled (2026-12-17)
	sockets, listed := []string{target.TmuxSocket}, map[string]bool{target.TmuxSocket: true}
	for _, e := range entries {
		if !listed[e.TmuxSocket] {
			listed[e.TmuxSocket] = true
			sockets = append(sockets, e.TmuxSocket)
		}
	}
	servers := map[string]bool{} // by pid
	inTree := func(path string) bool { return path == tree || strings.HasPrefix(path, tree+"/") }
	otherCount := 0
	for _, socket := range sockets {
		out, err := tmux.Command(socket, "list-panes", "-a", "-F",
			"#{pane_id}\t#{pane_start_path}\t#{pane_current_path}\t#{pane_current_command}\t#{pid}").Output()
		if err != nil {
			if socket == target.TmuxSocket {
				return usage, errors.New("cannot verify the other panes")
			}
			continue
		}
		lines := strings.Split(strings.TrimSpace(string(out)), "\n")
		server := lines[0][strings.LastIndex(lines[0], "\t")+1:]
		if servers[server] {
			continue
		}
		servers[server] = true
		for _, line := range lines {
			fields := strings.Split(line, "\t")
			if len(fields) != 5 || (socket == target.TmuxSocket && fields[0] == target.TmuxPane) ||
				(!inTree(fields[1]) && !inTree(fields[2])) {
				continue
			}
			otherCount++
			usage.otherAgent = usage.otherAgent || agentCommands[fields[3]] || paneHasAgentProcess(socket, fields[0])
			if socket == target.TmuxSocket && idleCheckoutShell(socket, fields[0], usage.targetWindow, tree) {
				usage.idleShell = fields[0]
			}
		}
	}
	if otherCount != 1 || usage.idleShell == "" {
		usage.blockingPane = otherCount > 0
		usage.idleShell = ""
	}
	return usage, nil
}

func idleCheckoutShell(socket, pane, window, tree string) bool {
	out, err := tmux.Command(socket, "display-message", "-p", "-t", pane,
		"#{window_id}\t#{pane_start_path}\t#{pane_current_path}\t#{pane_current_command}\t#{pane_pid}\t#{@wezterm_pane_role}\t#{@wezterm_agent_session_id}").Output()
	if err != nil {
		return false
	}
	fields := strings.Split(strings.TrimSuffix(string(out), "\n"), "\t")
	if len(fields) != 7 || fields[0] != window || fields[1] != tree || fields[2] != tree ||
		fields[5] != "" || fields[6] != "" {
		return false
	}
	switch fields[3] {
	case "sh", "ash", "bash", "dash", "fish", "ksh", "zsh":
	default:
		return false
	}
	pid, err := strconv.Atoi(fields[4])
	if err != nil || pid <= 0 {
		return false
	}
	children, err := proc.Children(pid)
	return err == nil && len(children) == 0
}

// processCwds is a var so tests can simulate an unreadable process table.
var processCwds = proc.Cwds

// worktreeProcessInUse fails closed: when the process table cannot be read
// the tree counts as in use, so reclaim never deletes a checkout an agent
// may still be running in.
func worktreeProcessInUse(tree string) bool {
	cwds, err := processCwds()
	if err != nil {
		return true
	}
	// lsof reports resolved paths (/tmp is /private/tmp on macOS)
	trees := []string{tree}
	if real, err := filepath.EvalSymlinks(tree); err == nil && real != tree {
		trees = append(trees, real)
	}
	for _, cwd := range cwds {
		for _, t := range trees {
			if cwd == t || strings.HasPrefix(cwd, t+"/") {
				return true
			}
		}
	}
	return false
}

func waitForWorktreeRelease(tree string, timeout time.Duration) time.Duration {
	started := time.Now()
	deadline := started.Add(timeout)
	for worktreeProcessInUse(tree) && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	return time.Since(started)
}

func sessionWorktreeStatus(tree string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	status, err := exec.CommandContext(ctx, "git", "-C", tree, "status",
		"--porcelain", "--untracked-files=all").Output()
	if err != nil {
		return "unavailable"
	}
	if len(status) > 0 {
		return "dirty"
	}
	return "clean"
}

func managedSessionBranch(tree string) bool {
	base := filepath.Base(tree)
	if strings.HasPrefix(base, "ticket-") || strings.HasPrefix(base, "claw-") {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	branch, err := exec.CommandContext(ctx, "git", "-C", tree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
	return err == nil && strings.HasPrefix(string(branch), "dev/")
}

func reclaimEmptySessionWorktree(repo, tree string) string {
	return reclaimSessionWorktree(repo, tree, false)
}

func reclaimSessionWorktree(repo, tree string, force bool) string {
	return reclaimSessionWorktreeTimed(repo, tree, force, nil)
}

func reclaimSessionWorktreeTimed(repo, tree string, force bool, phases *phaseTimer) string {
	if tree == repo {
		return "primary"
	}
	if !managedSessionBranch(tree) {
		return "unmanaged"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if !force {
		if sessionWorktreeStatus(tree) != "clean" {
			return "dirty"
		}
		if state, _ := gitIdle(tree); state != "idle" {
			return "undelivered"
		}
	}
	// Check processes as well as sessions. A shell or an agent before its
	// first attention event can still be using the checkout.
	if worktreeProcessInUse(tree) {
		return "in_use"
	}
	phases.mark("reclaim_check")
	reclaim := filepath.Join(wezrepo.Root(), "scripts", "runtime", "worktree", "worktree-task")
	args := []string{reclaim, "reclaim", "--worktree-root", tree, "--provider-mode", "off", "--keep-branch"}
	if force {
		args = append(args, "--force")
	}
	cmd := exec.CommandContext(ctx, "bash", args...)
	cmd.Dir = repo
	err := cmd.Run()
	phases.mark("git_remove")
	if err != nil {
		return "retained"
	}
	return "removed"
}

// phaseTimer splits a slow write into named steps on its log row: archive
// once took 15.6 s and the row could not say where (2026-12-12).
type phaseTimer struct {
	last  time.Time
	parts []string
}

func newPhaseTimer() *phaseTimer { return &phaseTimer{last: time.Now()} }

// mark records the time since the previous mark as <name>_ms; nil is a no-op
// so shared helpers can take an optional timer.
func (p *phaseTimer) mark(name string) {
	if p == nil {
		return
	}
	now := time.Now()
	p.parts = append(p.parts, fmt.Sprintf("%s_ms=%d", name, now.Sub(p.last).Milliseconds()))
	p.last = now
}

func (p *phaseTimer) String() string {
	if p == nil {
		return ""
	}
	return strings.Join(p.parts, " ")
}
