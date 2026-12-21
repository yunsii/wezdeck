package main

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// Match the terminal's own cancellation notices. Compare with a capture
// taken before pressing the key, so notices from older turns cannot confirm it.
var interruptNotice = map[string]*regexp.Regexp{
	"agy":    regexp.MustCompile(`(?m)^\s*⎿\s+Interrupted · What should Antigravity CLI do instead\?`),
	"claude": regexp.MustCompile(`(?m)^\s*⎿[\s\x{00a0}]+Interrupted · What should Claude do instead\?`),
	"codex":  regexp.MustCompile(`(?m)^\s*■ Conversation interrupted - use /feedback`),
	"grok":   regexp.MustCompile(`(?m)^\s*Turn cancelled by user in [^\n]+\.\s*$`),
}

var interruptInFlight sync.Map

func interruptTurn(e attention.Entry) string {
	started := e.TurnStarted
	if started == 0 {
		started = e.TS
	}
	return e.SessionID + "/" + strconv.FormatInt(started, 10)
}

func entryInterrupted(e attention.Entry, marker string) bool {
	return (e.Busy() || e.Status == "idle") && marker == interruptTurn(e)
}

func interruptSession(e attention.Entry) (any, error) {
	agent := sessionAgentFamily(e)
	notice := interruptNotice[agent]
	if notice == nil {
		return sendSessionKey(e, "C-c")
	}
	key := e.TmuxSocket + "/" + e.TmuxPane
	if _, inFlight := interruptInFlight.LoadOrStore(key, true); inFlight {
		return nil, errors.New("an interrupt is already in progress")
	}
	defer interruptInFlight.Delete(key)
	_, _, _, _, _, marker, alive := paneStateWithInterrupt(e)
	if !alive || !e.Busy() {
		return nil, errors.New("the session has no running turn")
	}
	reply := map[string]any{"v": 1, "ok": true, "interrupted": true}
	if sessionInterrupted(e, marker) {
		return reply, nil
	}
	capture := func() ([]byte, error) {
		return tmux.Command(e.TmuxSocket, "capture-pane", "-p", "-J", "-S", "-120", "-t", e.TmuxPane).Output()
	}
	before, err := capture()
	if err != nil {
		return nil, fmt.Errorf("capture pane before interrupt: %w", err)
	}
	seen := len(notice.FindAllIndex(before, -1))
	start := time.Now()
	if _, err := sendSessionKey(e, "C-c"); err != nil {
		return nil, err
	}
	deadline := start.Add(1500 * time.Millisecond)
	for {
		screen, err := capture()
		if err == nil && len(notice.FindAllIndex(screen, -1)) > seen {
			if out, err := tmux.Command(e.TmuxSocket, "set-option", "-p", "-t", e.TmuxPane,
				"@wezdeck_interrupted_turn", interruptTurn(e)).CombinedOutput(); err != nil {
				return nil, fmt.Errorf("record interrupt: %s", strings.TrimSpace(string(out)))
			}
			hostlog.Logf("session_interrupt", "id=%s agent=%s outcome=confirmed ms=%d", e.SessionID, agent, time.Since(start).Milliseconds())
			return reply, nil
		}
		if time.Now().After(deadline) {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	hostlog.Logf("session_interrupt", "id=%s agent=%s outcome=unconfirmed ms=%d", e.SessionID, agent, time.Since(start).Milliseconds())
	reply["interrupted"] = false
	return reply, nil
}
