package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// switchConversation starts the target before replacing an idle source pane,
// so a failed resume leaves the source conversation available.
func switchConversation(args json.RawMessage) (any, error) {
	var request struct {
		ID     string `json:"id"`
		Target string `json:"target"`
	}
	if json.Unmarshal(args, &request) != nil || !attention.SessionIDPattern.MatchString(request.Target) || request.ID == request.Target {
		return nil, errors.New("session.switch: invalid target")
	}
	source, err := guardSession(request.ID)
	if err != nil {
		return nil, err
	}
	_, cwd, command, _, profile, alive := paneState(source)
	if !alive || cwd == "" || profile == "" || !isAgentPane(command, source) ||
		!paneOwnsSessionAgent(command, profile, source.AgentName) ||
		profileFamily(profile) != sessionAgentFamily(source) {
		return nil, errors.New("session.switch: source pane is unavailable")
	}
	unlock, err := lockSessionWorktree(cwd)
	if err != nil {
		return nil, err
	}
	defer unlock()
	live, err := liveSessions()
	if err != nil {
		return nil, err
	}
	current, ok := live[request.ID]
	if !ok || current.TmuxPane != source.TmuxPane || current.TmuxSocket != source.TmuxSocket {
		return nil, errors.New("session.switch: source session changed")
	}
	_, recent, err := attention.Read()
	if err != nil {
		return nil, err
	}
	var selected *historyItem
	for _, item := range historyForWorktree(source, cwd, profile, live, recent) {
		if item.ID == request.Target {
			selected = &item
			break
		}
	}
	if selected == nil || !selected.CanSwitch {
		hostlog.Logf("session_switch", "from=%s to=%s outcome=target_unavailable", request.ID, request.Target)
		return nil, errors.New("session.switch: target is not available in this worktree and agent profile")
	}
	if selected.Open {
		hostlog.Logf("session_switch", "from=%s to=%s outcome=already_open", request.ID, request.Target)
		return map[string]any{"v": 1, "ok": true, "session_id": request.Target, "open": true}, nil
	}
	if codexClearedInSourcePane(source, request.Target, recent) {
		return switchCodexInSourcePane(source, request.Target, cwd, profile)
	}
	started := time.Now()
	launcher := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-launcher.sh")
	if testLauncher := os.Getenv("WEZDECK_SESSION_SWITCH_LAUNCHER"); testLauncher != "" {
		launcher = testLauncher
	}
	session, err := tmux.Command(source.TmuxSocket, "display-message", "-p", "-t", source.TmuxPane, "#{session_id}").Output()
	if err != nil {
		return nil, fmt.Errorf("session.switch: resolve tmux session: %w", err)
	}
	name := filepath.Base(cwd) + "-" + profile + "-resume"
	out, err := tmux.Command(source.TmuxSocket, "new-window", "-d", "-P", "-F", "#{pane_id}",
		"-t", strings.TrimSpace(string(session))+":", "-n", name, "-c", cwd,
		"-e", "WEZDECK_RESUME_SESSION_ID="+request.Target,
		"bash", launcher, profile).CombinedOutput()
	if err != nil {
		hostlog.Logf("session_switch", "from=%s to=%s outcome=launch_failed ms=%d", request.ID, request.Target, time.Since(started).Milliseconds())
		return nil, fmt.Errorf("session.switch: start agent: %s", strings.TrimSpace(string(out)))
	}
	pane := strings.TrimSpace(string(out))
	keep := false
	defer func() {
		if !keep {
			_ = tmux.Command(source.TmuxSocket, "kill-window", "-t", pane).Run()
		}
	}()
	_ = tmux.Command(source.TmuxSocket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:"+profile).Run()
	_ = tmux.Command(source.TmuxSocket, "set-option", "-p", "-t", pane, "@wezterm_agent_profile", profile).Run()
	_ = tmux.Command(source.TmuxSocket, "set-window-option", "-t", pane, "@wezterm_window_agent_profile", profile).Run()
	ready, readyErr := waitSwitchedAgentReady(source.TmuxSocket, pane, profile)
	resumed := source
	resumed.TmuxPane = pane
	_, resumedCwd, command, _, resumedProfile, paneAlive := paneState(resumed)
	if readyErr != nil || !paneAlive || !ready.HasAgent || resumedCwd != cwd ||
		profileFamily(resumedProfile) != profileFamily(profile) || !isAgentPane(command, resumed) {
		hostlog.Logf("session_switch", "from=%s to=%s pane=%s outcome=not_ready reason=%s ms=%d", request.ID, request.Target, pane, ready.Reason, time.Since(started).Milliseconds())
		return nil, errors.New("session.switch: the resumed agent did not become ready")
	}
	if err := recordSwitchedConversation(request.Target, source, pane, profile); err != nil {
		hostlog.Logf("session_switch", "from=%s to=%s pane=%s outcome=record_failed ms=%d", request.ID, request.Target, pane, time.Since(started).Milliseconds())
		return nil, err
	}
	keep = true
	outcome := "ready_parallel"
	if source.Status != "running" && source.WaitingKind == "" {
		if err := closeSwitchedSourcePane(source, cwd, profile); err != nil {
			hostlog.Logf("session_switch", "from=%s to=%s pane=%s outcome=source_close_failed error=%q", request.ID, request.Target, source.TmuxPane, err.Error())
		} else {
			outcome = "ready_replaced"
			if err := archiveSwitchedSource(source, request.Target); err != nil {
				hostlog.Logf("session_switch", "from=%s to=%s outcome=archive_warning error=%q", request.ID, request.Target, err.Error())
			}
		}
	}
	hostlog.Logf("session_switch", "from=%s to=%s pane=%s profile=%s outcome=%s ready_ms=%d total_ms=%d",
		request.ID, request.Target, pane, profile, outcome, ready.Duration.Milliseconds(), time.Since(started).Milliseconds())
	return map[string]any{"v": 1, "ok": true, "session_id": request.Target, "pane": pane}, nil
}

func closeSwitchedSourcePane(source attention.Entry, cwd, profile string) error {
	resolve := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-session-resolve.sh")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bash", "-c", `
		source "$1"
		agent_session_unpin_pane "$2" "$3"
		if ! tmux kill-pane -t "$2"; then
			agent_session_pin_pane "$2" "$4" "$5" "$3"
			exit 1
		fi
	`, "session-switch", resolve, source.TmuxPane, cwd, source.SessionID, profile)
	cmd.Env = append(os.Environ(), "TMUX="+source.TmuxSocket+",0,0")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("session.switch: close source pane: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func archiveSwitchedSource(source attention.Entry, target string) error {
	stateScript := filepath.Join(wezrepo.Root(), "scripts", "runtime", "attention-state-lib.sh")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bash", "-c", `
		source "$1"
		attention_state_evict_session "$2" "$3" "$4" "$6"
		attention_mark_cleared "$2" "$6" "$4" "$5" "$3"
	`, "session-switch", stateScript, source.TmuxSocket, source.TmuxSession,
		target, source.SessionID, source.TmuxPane)
	cmd.Env = os.Environ()
	if path := os.Getenv("WEZDECK_ATTENTION_FILE"); path != "" {
		cmd.Env = append(cmd.Env, "WEZDECK_ATTENTION_STATE_PATH="+path, "WEZTERM_ATTENTION_LOCK_FILE="+path+".lock")
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("session.switch: archive source: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func codexClearedInSourcePane(source attention.Entry, target string, recent []attention.Recent) bool {
	if sessionAgentFamily(source) != "codex" || !isPendingSessionID(source.SessionID) ||
		source.Status == "running" || source.WaitingKind != "" || source.LastUserPrompt != "" {
		return false
	}
	for _, row := range recent {
		if row.SessionID == target && row.ClearedTo == source.SessionID &&
			row.TmuxSocket == source.TmuxSocket && row.TmuxSession == source.TmuxSession &&
			row.TmuxPane == source.TmuxPane {
			return true
		}
	}
	return false
}

func waitSwitchedAgentReady(socket, pane, profile string) (agentReadyInfo, error) {
	ready, err := waitAgentReadyDetailed(socket, pane, 12*time.Second)
	if err != nil || profileFamily(profile) != "codex" {
		return ready, err
	}
	deadline := time.Now().Add(codexLockWatch)
	for time.Now().Before(deadline) {
		screen, captureErr := tmux.Command(socket, "capture-pane", "-p", "-t", pane).Output()
		if captureErr != nil {
			return ready, errors.New("Codex pane closed after startup")
		}
		if isCodexConversationLocked(string(screen)) {
			return ready, errors.New("Codex conversation is still open in another app")
		}
		time.Sleep(150 * time.Millisecond)
	}
	return ready, nil
}

func switchCodexInSourcePane(source attention.Entry, target, cwd, profile string) (any, error) {
	started := time.Now()
	launcher := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-launcher.sh")
	if testLauncher := os.Getenv("WEZDECK_SESSION_SWITCH_LAUNCHER"); testLauncher != "" {
		launcher = testLauncher
	}
	if out, err := tmux.Command(source.TmuxSocket, "respawn-pane", "-k", "-t", source.TmuxPane, "-c", cwd,
		"-e", "WEZDECK_RESUME_SESSION_ID="+target, "bash", launcher, profile).CombinedOutput(); err != nil {
		return nil, fmt.Errorf("session.switch: resume in source pane: %w: %s", err, strings.TrimSpace(string(out)))
	}
	ready, err := waitSwitchedAgentReady(source.TmuxSocket, source.TmuxPane, profile)
	_, resumedCwd, command, _, resumedProfile, alive := paneState(source)
	if err != nil || !alive || !ready.HasAgent || resumedCwd != cwd ||
		profileFamily(resumedProfile) != "codex" || !isAgentPane(command, source) {
		rollbackErr := restoreBlankCodexPane(source, target, cwd, profile, launcher)
		hostlog.Logf("session_switch", "from=%s to=%s pane=%s outcome=in_place_failed reason=%q ms=%d",
			source.SessionID, target, source.TmuxPane, hostlog.ErrText(err), time.Since(started).Milliseconds())
		if rollbackErr != nil {
			return nil, fmt.Errorf("session.switch: Codex resume and blank-pane rollback failed: %w", rollbackErr)
		}
		return nil, errors.New("session.switch: Codex could not resume the previous conversation")
	}
	if err := recordSwitchedConversation(target, source, source.TmuxPane, profile); err != nil {
		_ = restoreBlankCodexPane(source, target, cwd, profile, launcher)
		return nil, err
	}
	if err := markInPlaceConversationReplaced(source, target); err != nil {
		hostlog.Logf("session_switch", "from=%s to=%s pane=%s outcome=redirect_warning error=%q",
			source.SessionID, target, source.TmuxPane, err.Error())
	}
	hostlog.Logf("session_switch", "from=%s to=%s pane=%s profile=%s outcome=ready_in_place ready_ms=%d total_ms=%d",
		source.SessionID, target, source.TmuxPane, profile, ready.Duration.Milliseconds(), time.Since(started).Milliseconds())
	return map[string]any{"v": 1, "ok": true, "session_id": target, "pane": source.TmuxPane}, nil
}

func restoreBlankCodexPane(source attention.Entry, target, cwd, profile, launcher string) error {
	resolve := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-session-resolve.sh")
	cmd := exec.Command("bash", "-c", `source "$1"; agent_session_unpin_pane "$2" "$3"`, "switch-rollback", resolve, source.TmuxPane, cwd)
	cmd.Env = append(os.Environ(), "TMUX="+source.TmuxSocket+",0,0")
	_ = cmd.Run()
	if err := tmux.Command(source.TmuxSocket, "respawn-pane", "-k", "-t", source.TmuxPane, "-c", cwd,
		"-e", "WEZDECK_FORCE_FRESH_SESSION=1", "bash", launcher, profile).Run(); err != nil {
		return err
	}
	stateScript := filepath.Join(wezrepo.Root(), "scripts", "runtime", "attention-state-lib.sh")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	state := exec.CommandContext(ctx, "bash", "-c", `
		source "$1"
		attention_state_evict_session "$2" "$3" "$4" "$5"
		attention_mark_cleared "$2" "$5" "$4" "$6" "$3"
	`, "switch-rollback", stateScript, source.TmuxSocket, source.TmuxSession, source.SessionID,
		source.TmuxPane, target)
	state.Env = os.Environ()
	if path := os.Getenv("WEZDECK_ATTENTION_FILE"); path != "" {
		state.Env = append(state.Env, "WEZDECK_ATTENTION_STATE_PATH="+path, "WEZTERM_ATTENTION_LOCK_FILE="+path+".lock")
	}
	return state.Run()
}

func markInPlaceConversationReplaced(source attention.Entry, target string) error {
	stateScript := filepath.Join(wezrepo.Root(), "scripts", "runtime", "attention-state-lib.sh")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bash", "-c", `source "$1"; attention_mark_cleared "$2" "$3" "$4" "$5" "$6"`,
		"switch-in-place", stateScript, source.TmuxSocket, source.TmuxPane, target, source.SessionID, source.TmuxSession)
	cmd.Env = os.Environ()
	if path := os.Getenv("WEZDECK_ATTENTION_FILE"); path != "" {
		cmd.Env = append(cmd.Env, "WEZDECK_ATTENTION_STATE_PATH="+path, "WEZTERM_ATTENTION_LOCK_FILE="+path+".lock")
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("session.switch: record in-place replacement: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func recordSwitchedConversation(target string, source attention.Entry, pane, profile string) error {
	out, err := tmux.Command(source.TmuxSocket, "display-message", "-p", "-t", pane,
		"#{window_id}\t#{window_name}").Output()
	if err != nil {
		return fmt.Errorf("session.switch: new pane disappeared: %w", err)
	}
	parts := strings.SplitN(strings.TrimSpace(string(out)), "\t", 2)
	if len(parts) != 2 {
		return errors.New("session.switch: cannot identify resumed pane")
	}
	stateScript := filepath.Join(wezrepo.Root(), "scripts", "runtime", "attention-state-lib.sh")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bash", "-c", `
		source "$1"
		attention_state_upsert "$2" "" "$3" "$4" "$5" "$6" done resumed "$7" "" "" "$8" "$9"
	`, "session-switch", stateScript, target, source.TmuxSocket, source.TmuxSession,
		parts[0], pane, source.GitBranch, profileFamily(profile), parts[1])
	cmd.Env = os.Environ()
	if path := os.Getenv("WEZDECK_ATTENTION_FILE"); path != "" {
		cmd.Env = append(cmd.Env, "WEZDECK_ATTENTION_STATE_PATH="+path, "WEZTERM_ATTENTION_LOCK_FILE="+path+".lock")
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("session.switch: record resumed session: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
