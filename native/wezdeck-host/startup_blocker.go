package main

// Startup dialogs that end the agent on the wrong key. Claude Code's
// Bypass Permissions warning (a full-access launch before the user accepted
// it once) preselects "No, exit": the Enter of a pasted message, or any key
// from the web key strip, closes the agent and the web pane with it. The web
// console never shows this screen, so writes are refused until it is answered
// at the terminal, and an upgrade restart that lands on it counts as failed.

import (
	"errors"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

var errStartupBlocked = errors.New("the agent is waiting at its Bypass Permissions confirmation; answer it at the terminal")

// detectStartupBlocker names the blocking dialog on screen, or "".
func detectStartupBlocker(screen string) string {
	s := strings.Join(strings.Fields(screen), " ")
	if strings.Contains(s, "Bypass Permissions mode") &&
		strings.Contains(s, "No, exit") && strings.Contains(s, "Yes, I accept") {
		return "claude_bypass_confirm"
	}
	return ""
}

// paneStartupBlocker reads the pane's screen; "" when it cannot be read.
func paneStartupBlocker(socket, pane string) string {
	screen, err := tmux.Command(socket, "capture-pane", "-p", "-t", pane).Output()
	if err != nil {
		return ""
	}
	return detectStartupBlocker(string(screen))
}

// refuseStartupBlocked guards a write into a session's pane.
func refuseStartupBlocked(e attention.Entry, id, action string) error {
	kind := paneStartupBlocker(e.TmuxSocket, e.TmuxPane)
	if kind == "" {
		return nil
	}
	hostlog.Logf("startup_blocker", "outcome=refused id=%s pane=%s action=%s kind=%s", id, e.TmuxPane, action, kind)
	return errStartupBlocked
}

var restartSettleWindow = 15 * time.Second

// waitRestartSettled watches a respawned pane for its first seconds: the pane
// must stay alive and must not stop at a blocking startup dialog.
func waitRestartSettled(socket, pane string, limit time.Duration) error {
	deadline := time.Now().Add(limit)
	for {
		screen, err := tmux.Command(socket, "capture-pane", "-p", "-t", pane).Output()
		if err != nil {
			return errors.New("the agent pane closed after the restart")
		}
		if kind := detectStartupBlocker(string(screen)); kind != "" {
			return errors.New("the restarted agent stopped at its Bypass Permissions confirmation")
		}
		if !time.Now().Before(deadline) {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
}
