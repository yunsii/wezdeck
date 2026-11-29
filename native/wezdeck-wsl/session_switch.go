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
)

// switchConversation resumes an archived conversation in a detached sibling
// pane. The source pane keeps running, so a failed resume cannot discard it.
func switchConversation(args json.RawMessage) (any, error) {
	var request struct {
		ID     string `json:"id"`
		Target string `json:"target"`
	}
	if json.Unmarshal(args, &request) != nil || !sessionIDPattern.MatchString(request.Target) || request.ID == request.Target {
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
	_, recent, err := readAttentionDoc()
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
		relayLogf("session_switch", "from=%s to=%s outcome=target_unavailable", request.ID, request.Target)
		return nil, errors.New("session.switch: target is not available in this worktree and agent profile")
	}
	if selected.Open {
		relayLogf("session_switch", "from=%s to=%s outcome=already_open", request.ID, request.Target)
		return map[string]any{"v": 1, "ok": true, "session_id": request.Target, "open": true}, nil
	}
	started := time.Now()
	launcher := filepath.Join(repoRoot(), "scripts", "runtime", "agent-launcher.sh")
	if testLauncher := os.Getenv("WEZDECK_SESSION_SWITCH_LAUNCHER"); testLauncher != "" {
		launcher = testLauncher
	}
	session, err := tmuxCmd(source.TmuxSocket, "display-message", "-p", "-t", source.TmuxPane, "#{session_id}").Output()
	if err != nil {
		return nil, fmt.Errorf("session.switch: resolve tmux session: %w", err)
	}
	name := filepath.Base(cwd) + "-" + profile + "-resume"
	out, err := tmuxCmd(source.TmuxSocket, "new-window", "-d", "-P", "-F", "#{pane_id}",
		"-t", strings.TrimSpace(string(session))+":", "-n", name, "-c", cwd,
		"-e", "WEZDECK_RESUME_SESSION_ID="+request.Target,
		"bash", launcher, profile).CombinedOutput()
	if err != nil {
		relayLogf("session_switch", "from=%s to=%s outcome=launch_failed ms=%d", request.ID, request.Target, time.Since(started).Milliseconds())
		return nil, fmt.Errorf("session.switch: start agent: %s", strings.TrimSpace(string(out)))
	}
	pane := strings.TrimSpace(string(out))
	keep := false
	defer func() {
		if !keep {
			_ = tmuxCmd(source.TmuxSocket, "kill-window", "-t", pane).Run()
		}
	}()
	_ = tmuxCmd(source.TmuxSocket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:"+profile).Run()
	_ = tmuxCmd(source.TmuxSocket, "set-option", "-p", "-t", pane, "@wezterm_agent_profile", profile).Run()
	_ = tmuxCmd(source.TmuxSocket, "set-window-option", "-t", pane, "@wezterm_window_agent_profile", profile).Run()
	ready, readyErr := waitAgentReadyDetailed(source.TmuxSocket, pane, 12*time.Second)
	resumed := source
	resumed.TmuxPane = pane
	_, resumedCwd, command, _, resumedProfile, paneAlive := paneState(resumed)
	if readyErr != nil || !paneAlive || !ready.HasAgent || resumedCwd != cwd ||
		profileFamily(resumedProfile) != profileFamily(profile) || !isAgentPane(command, resumed) {
		relayLogf("session_switch", "from=%s to=%s pane=%s outcome=not_ready reason=%s ms=%d", request.ID, request.Target, pane, ready.Reason, time.Since(started).Milliseconds())
		return nil, errors.New("session.switch: the resumed agent did not become ready")
	}
	if err := recordSwitchedConversation(request.Target, source, pane, profile); err != nil {
		relayLogf("session_switch", "from=%s to=%s pane=%s outcome=record_failed ms=%d", request.ID, request.Target, pane, time.Since(started).Milliseconds())
		return nil, err
	}
	keep = true
	relayLogf("session_switch", "from=%s to=%s pane=%s profile=%s outcome=ready ready_ms=%d total_ms=%d",
		request.ID, request.Target, pane, profile, ready.Duration.Milliseconds(), time.Since(started).Milliseconds())
	return map[string]any{"v": 1, "ok": true, "session_id": request.Target, "pane": pane}, nil
}

func recordSwitchedConversation(target string, source attentionEntry, pane, profile string) error {
	out, err := tmuxCmd(source.TmuxSocket, "display-message", "-p", "-t", pane,
		"#{window_id}\t#{window_name}").Output()
	if err != nil {
		return fmt.Errorf("session.switch: new pane disappeared: %w", err)
	}
	parts := strings.SplitN(strings.TrimSpace(string(out)), "\t", 2)
	if len(parts) != 2 {
		return errors.New("session.switch: cannot identify resumed pane")
	}
	stateScript := filepath.Join(repoRoot(), "scripts", "runtime", "attention-state-lib.sh")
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
