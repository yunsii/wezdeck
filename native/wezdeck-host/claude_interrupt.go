package main

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// A turn the user ends with Esc / Ctrl+C in the terminal fires no Stop hook:
// Claude only appends a "[Request interrupted by user…]" row. Without this
// check the entry stays running until the next prompt. Web interrupts set the
// pane marker instead; this covers presses made in the terminal itself, and
// Esc on an open prompt from either side (no marker, status waiting).

const claudeInterruptTailWindow = 128 << 10

type claudeInterruptScan struct {
	size  int64
	mtime time.Time
	at    int64 // ms of the newest main-chain row when it is an interrupt; 0 otherwise
}

var (
	claudeInterruptCache  sync.Map // path -> claudeInterruptScan
	claudeInterruptLogged sync.Map // turn id -> struct{}
)

func sessionInterrupted(e attention.Entry, marker string) bool {
	return entryInterrupted(e, marker) || claudeTranscriptInterrupted(e)
}

func settleInterrupted(e attention.Entry) attention.Entry {
	e.Status, e.RunningKind, e.WaitingKind = "idle", "", ""
	return e
}

func claudeTranscriptInterrupted(e attention.Entry) bool {
	waiting := e.Status == "waiting"
	if !e.Busy() && !waiting {
		return false
	}
	path, agent := findTranscript(e.SessionID)
	if agent != "claude" || path == "" {
		return false
	}
	started := e.TurnStarted
	if started == 0 {
		started = e.TS
	}
	// A background subagent can ask after the main turn was interrupted, so a
	// prompt is only dismissed by an interrupt newer than the prompt itself.
	if waiting {
		started = e.TS
	}
	at := claudeInterruptAt(path)
	// The prompt hook can land before Claude writes the new prompt row, so an
	// interrupt from an earlier turn must not settle the one just started.
	if at == 0 || at < started {
		return false
	}
	if _, seen := claudeInterruptLogged.LoadOrStore(interruptTurn(e), struct{}{}); !seen {
		hostlog.Logf("session_interrupt", "id=%s agent=claude outcome=settled source=transcript from=%s lag_ms=%d", e.SessionID, e.Status, time.Now().UnixMilli()-at)
	}
	return true
}

func claudeInterruptAt(path string) int64 {
	info, err := os.Stat(path)
	if err != nil {
		return 0
	}
	if v, ok := claudeInterruptCache.Load(path); ok {
		if s := v.(claudeInterruptScan); s.size == info.Size() && s.mtime.Equal(info.ModTime()) {
			return s.at
		}
	}
	data, err := readTailFile(path, claudeInterruptTailWindow)
	if err != nil {
		return 0
	}
	at := lastClaudeInterrupt(data, false)
	claudeInterruptCache.Store(path, claudeInterruptScan{size: info.Size(), mtime: info.ModTime(), at: at})
	return at
}

// lastClaudeInterrupt returns the interrupt row's time when it is the newest
// user/assistant row, else 0. Main-chain rows only, unless sidechain: a
// subagent's own transcript is all sidechain rows.
func lastClaudeInterrupt(data []byte, sidechain bool) int64 {
	var at int64
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		var row struct {
			Type        string          `json:"type"`
			IsSidechain bool            `json:"isSidechain"`
			Timestamp   string          `json:"timestamp"`
			Message     json.RawMessage `json:"message"`
		}
		if json.Unmarshal(line, &row) != nil {
			continue
		}
		if (row.Type != "user" && row.Type != "assistant") || (row.IsSidechain && !sidechain) {
			continue
		}
		at = 0
		if row.Type != "user" || !claudeRowIsInterrupt(row.Message) {
			continue
		}
		if ts, err := time.Parse(time.RFC3339Nano, row.Timestamp); err == nil {
			at = ts.UnixMilli()
		}
	}
	return at
}

func claudeRowIsInterrupt(raw json.RawMessage) bool {
	var msg struct {
		Content json.RawMessage `json:"content"`
	}
	if json.Unmarshal(raw, &msg) != nil {
		return false
	}
	var text string
	if json.Unmarshal(msg.Content, &text) == nil {
		return strings.HasPrefix(strings.TrimSpace(text), "[Request interrupted by user")
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(msg.Content, &parts) != nil {
		return false
	}
	for _, p := range parts {
		if p.Type == "text" && strings.HasPrefix(strings.TrimSpace(p.Text), "[Request interrupted by user") {
			return true
		}
	}
	return false
}
