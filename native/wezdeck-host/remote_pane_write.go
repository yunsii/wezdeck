package main

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// Both relay transports already carry error strings. Keep a stable prefix for
// partial sends so old clients get a readable error and new clients can
// distinguish it from a rejected key.
const paneSubmitErrorPrefix = "tmux submit failed after paste: "

type paneWriteError struct {
	stage  string
	detail string
}

func (e *paneWriteError) Error() string {
	switch e.stage {
	case "load_buffer":
		return "tmux load-buffer: " + e.detail
	case "paste":
		return "tmux paste-buffer: " + e.detail
	case "submit":
		return paneSubmitErrorPrefix + e.detail
	default:
		return "tmux send-keys: " + e.detail
	}
}

func logPaneWrite(e attention.Entry, op, action string, started time.Time, err error) {
	logPaneWriteKey(e, op, action, "", started, err)
}

// logPaneWriteKey also names the key for action=key, so a dialog that closed
// on its own can be told apart from an Escape / C-c sent by a client. Keys
// come from allowedKeys only; message text never reaches this row.
func logPaneWriteKey(e attention.Entry, op, action, key string, started time.Time, err error) {
	elapsed := time.Since(started).Milliseconds()
	stage := "dispatched"
	snapshot := ""
	if err != nil {
		var failure *paneWriteError
		if errors.As(err, &failure) {
			stage = failure.stage
		} else {
			stage = "unknown"
		}
		snapshot = paneWriteClientSnapshot(e.TmuxSocket)
	}
	keyField := ""
	if key != "" {
		keyField = fmt.Sprintf(" key=%q", key)
	}
	hostlog.Logf("pane_write", "op_id=%q action=%q%s session=%q pane=%q stage=%q ok=%t ms=%d clients=%q",
		op, action, keyField, e.SessionID, e.TmuxPane, stage, err == nil, elapsed, snapshot)
}

// Capture flags from the whole server: tmux may select a client attached
// to a different session than the target pane.
func paneWriteClientSnapshot(socket string) string {
	out, err := tmux.Command(socket, "list-clients", "-F", "#{client_pid}:#{session_id}:#{client_flags}").Output()
	if err != nil {
		return "unavailable"
	}
	flags := strings.Fields(string(out))
	if len(flags) == 0 {
		return "none"
	}
	if len(flags) > 12 {
		return strings.Join(flags[:12], " ") + fmt.Sprintf(" (+%d)", len(flags)-12)
	}
	return strings.Join(flags, " ")
}
