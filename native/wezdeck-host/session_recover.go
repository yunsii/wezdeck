package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// A pinned shell that still owns its conversation can be resumed in place.
// Two ways to get one: the Codex TUI exited under a tracked pane, or cold
// restore left the pane dormant (@wezdeck_dormant) instead of starting the
// agent at boot, so idle history costs no process or inotify instance.
func canRecoverSession(e attention.Entry, p tmuxPaneSnap) bool {
	return attention.SessionIDPattern.MatchString(e.SessionID) && !isPendingSessionID(e.SessionID) &&
		p.id != "" && p.pid > 0 && p.session == e.TmuxSession &&
		p.agentSessionID == e.SessionID && shells[p.cmd] && !paneHasLauncherArgFromPID(p.pid)
}

// recoverProfile: the launcher profile for a recovered pane. The pane's
// managed profile wins when it is the transcript's family (a Kimi window
// stays Kimi); otherwise the transcript's family. A disabled profile stays
// a shell unless its window carries the grouped-debug marker.
func recoverProfile(p tmuxPaneSnap, family string) (string, bool) {
	if family == "" {
		return "", false
	}
	profile := family
	if p.profile != "" && profileFamily(p.profile) == family {
		profile = p.profile
	}
	if disabled, err := agentProfileDisabled(profile); (err != nil || disabled) && !p.debugUnavailable {
		return "", false
	}
	return profile, true
}

// recoverLocks: one recovery per session at a time. A manual 恢复 and a
// send (or two sends) may resume the same dormant session; the second
// caller waits and then finds the agent running instead of failing.
var (
	recoverLocks sync.Map // session id → *sync.Mutex
	recoveredMu  sync.Mutex
	recoveredAt  = map[string]time.Time{} // last successful recovery
	recoverBusy  = map[string]int{}       // callers holding or awaiting the lock
)

// lockRecover returns the unlock and when this caller started waiting.
func lockRecover(id string) (func(), time.Time) {
	waitFrom := time.Now()
	recoveredMu.Lock()
	recoverBusy[id]++
	recoveredMu.Unlock()
	mu, _ := recoverLocks.LoadOrStore(id, &sync.Mutex{})
	mu.(*sync.Mutex).Lock()
	return func() {
		mu.(*sync.Mutex).Unlock()
		recoveredMu.Lock()
		if recoverBusy[id]--; recoverBusy[id] <= 0 {
			delete(recoverBusy, id)
		}
		recoveredMu.Unlock()
	}, waitFrom
}

// recoveryInFlight: a recovery holds or waits for the session's lock. The
// pane drops @wezdeck_dormant at respawn, before the agent is ready.
func recoveryInFlight(id string) bool {
	recoveredMu.Lock()
	defer recoveredMu.Unlock()
	return recoverBusy[id] > 0
}

// resumedWhileWaiting: another caller resumed the session while this one
// waited for the lock. Only that counts as success; a plain second recovery
// of a running pane is still refused.
func resumedWhileWaiting(id string, waitFrom time.Time) bool {
	recoveredMu.Lock()
	defer recoveredMu.Unlock()
	return recoveredAt[id].After(waitFrom)
}

func markRecovered(id string) {
	recoveredMu.Lock()
	recoveredAt[id] = time.Now()
	recoveredMu.Unlock()
}

// resumablePaneFor: the session's pane is a pinned shell its conversation
// can resume in — dormant (cold restore, auto dormancy) or left by an agent
// that exited on its own. The Web has no 恢复 button: a sent message is
// what resumes it.
func resumablePaneFor(id string) bool {
	if !attention.SessionIDPattern.MatchString(id) {
		return false
	}
	active, recent, err := attention.Read()
	if err != nil {
		return false
	}
	entries, snap, closed := liveSessionsWithContext(active, recent)
	e, ok := entries[id]
	if !ok || closed[id] {
		return false
	}
	p := snap[e.TmuxSocket+"|"+e.TmuxPane]
	if _, gone := goneCheckoutOf(p.cwd); gone || !canRecoverSession(e, p) {
		return false // an agent cannot start in a directory that is gone
	}
	path, family := findTranscript(id)
	_, profileOK := recoverProfile(p, family)
	return path != "" && profileOK
}

// resumeDormantForSend: text sent to a resumable session goes to its agent,
// never to the shell, so the agent is resumed first (same path as
// session.restart {recover:true}) and the send waits until it is ready.
func resumeDormantForSend(id, via string) (bool, error) {
	if !resumablePaneFor(id) && !recoveryInFlight(id) {
		return false, nil
	}
	unlock, _ := lockRecover(id)
	defer unlock()
	if !resumablePaneFor(id) {
		// resumed by another caller while this send waited (or that
		// recovery failed and left no resumable shell): check the pane again
		return true, nil
	}
	started := time.Now()
	_, err := recoverSessionLocked(id, "send", time.Now())
	hostlog.Logf("session_recover", "id=%s trigger=send via=%q outcome=%s ms=%d err=%q",
		id, via, map[bool]string{true: "send_resumed", false: "send_resume_failed"}[err == nil],
		time.Since(started).Milliseconds(), hostlog.ErrText(err))
	return true, err
}

// Only the tracked, pinned shell is eligible. The tmux conditional checks
// the shell again in the same command queue that replaces it.
func recoverSession(id string) (any, error) {
	unlock, waitFrom := lockRecover(id)
	defer unlock()
	return recoverSessionLocked(id, "restart", waitFrom)
}

func recoverSessionLocked(id, trigger string, waitFrom time.Time) (any, error) {
	active, recent, err := attention.Read()
	if err != nil {
		return nil, err
	}
	entries, snap, closed := liveSessionsWithContext(active, recent)
	e := entries[id]
	pane := snap[e.TmuxSocket+"|"+e.TmuxPane]
	if closed[id] || !canRecoverSession(e, pane) {
		// another caller resumed it while this one waited for the lock
		if resumedWhileWaiting(id, waitFrom) && pane.id != "" && pane.agentSessionID == id && !pane.dormant {
			hostlog.Logf("session_recover", "id=%s pane=%s trigger=%s outcome=already_running", id, pane.id, trigger)
			return map[string]any{"v": 1, "ok": true, "id": id, "already_running": true}, nil
		}
		return nil, errors.New("the original pane is unavailable for recovery")
	}
	if _, gone := goneCheckoutOf(pane.cwd); gone {
		hostlog.Logf("session_recover", "id=%s pane=%s trigger=%s outcome=checkout_gone", id, pane.id, trigger)
		return nil, errors.New("the session's directory was deleted; start a new session")
	}
	unlock, err := lockSessionWorktree(pane.cwd)
	if err != nil {
		return nil, err
	}
	defer unlock()
	_, family := findTranscript(id)
	profile, ok := recoverProfile(pane, family)
	if !ok {
		return nil, errors.New("the original transcript or agent profile is unavailable")
	}
	if act := deskActivity(e); act > 0 && time.Since(time.Unix(act, 0)) < deskIdle {
		return nil, errors.New("someone just used this terminal; try again in a moment")
	}

	runtime := filepath.Join(wezrepo.Root(), "scripts", "runtime")
	condition := fmt.Sprintf("#{&&:#{==:#{pane_pid},%d},#{&&:#{==:#{pane_current_command},%s},#{==:#{@wezterm_agent_session_id},%s}}}", pane.pid, pane.cmd, id)
	command := fmt.Sprintf("respawn-pane -k -t %s -e %s -e WEZDECK_FORCE_FRESH_SESSION=0 bash %s bash %s %s",
		pane.id, strconv.Quote("WEZDECK_RESUME_SESSION_ID="+id),
		strconv.Quote(filepath.Join(runtime, "primary-pane-wrapper.sh")),
		strconv.Quote(filepath.Join(runtime, "agent-launcher.sh")), profile)
	out, err := tmux.Command(e.TmuxSocket, "if-shell", "-F", "-t", pane.id, condition,
		command, "display-message -p recovery_target_changed").CombinedOutput()
	if err != nil || strings.Contains(string(out), "recovery_target_changed") {
		hostlog.Logf("session_recover", "id=%s pane=%s outcome=target_unavailable", id, pane.id)
		return nil, errors.New("the terminal changed before recovery could start")
	}
	for _, opt := range []string{"@wezdeck_dormant", "@wezdeck_dormant_reason", "@wezdeck_dormant_at"} {
		_ = tmux.Command(e.TmuxSocket, "set-option", "-p", "-u", "-t", pane.id, opt).Run()
	}
	hostlog.Logf("session_recover", "id=%s pane=%s agent=%s profile=%s dormant=%t trigger=%s outcome=launched",
		id, pane.id, family, profile, pane.dormant, trigger)
	limit := 8 * time.Second
	if family != "codex" {
		// a long Claude / agy transcript takes a while to replay on resume
		limit = 20 * time.Second
	}
	ready, readyErr := waitAgentReadyDetailed(e.TmuxSocket, pane.id, limit)
	_, _, cmd, _, _, alive := paneState(e)
	if readyErr == nil && ready.Reason == "tui_ready" && ready.HasAgent && alive &&
		(family != "codex" || cmd == "codex") {
		hostlog.Logf("session_recover", "id=%s pane=%s outcome=ready duration_ms=%d",
			id, pane.id, ready.Duration.Milliseconds())
		markRecovered(id)
		return map[string]any{"v": 1, "ok": true, "id": id}, nil
	}
	hostlog.Logf("session_recover", "id=%s pane=%s outcome=unconfirmed command=%s reason=%s duration_ms=%d",
		id, pane.id, cmd, ready.Reason, ready.Duration.Milliseconds())
	return nil, errors.New("the agent did not become ready in the original terminal")
}
