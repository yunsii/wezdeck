package main

// Streaming reply: Claude Code writes a reply's text to the transcript only
// once the message is complete — a long answer showed nothing on the page
// for its whole length (2 s for 25 short lines, 2026-12-03). Its
// MessageDisplay hook fires about every 100 ms while the reply streams, and
// scripts/claude-hooks/message-stream.sh keeps each message's batches in
// ~/.local/state/wezdeck/claude-stream/<session_id>.jsonl. A session read
// returns `streaming: {id, text}` — the lines so far — while the turn runs
// and the transcript does not hold that text yet; the page draws it where
// the transcript line will land (chat-thread.tsx), and the session watcher
// pushes each new batch (session_watch.go).

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

func claudeStreamDir() string {
	if p := os.Getenv("WEZDECK_CLAUDE_STREAM_DIR"); p != "" {
		return p
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local/state/wezdeck/claude-stream")
}

// claudeStreamPath: the stream file of the chat whose transcript is `path`
// (named by Claude's session id, the transcript's base name).
func claudeStreamPath(transcript string) string {
	if transcript == "" {
		return ""
	}
	id := strings.TrimSuffix(filepath.Base(transcript), ".jsonl")
	return filepath.Join(claudeStreamDir(), id+".jsonl")
}

type streamBatch struct {
	MessageID string `json:"message_id"`
	Index     int    `json:"index"`
	Final     bool   `json:"final"`
	Delta     string `json:"delta"`
}

type streamingReply struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Final bool   `json:"final,omitempty"`
}

// readClaudeStream: the newest message in the stream file, its batches in
// order, and when the file was last written.
func readClaudeStream(path string) (streamingReply, time.Time, bool) {
	st, err := os.Stat(path)
	if err != nil {
		return streamingReply{}, time.Time{}, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return streamingReply{}, time.Time{}, false
	}
	var batches []streamBatch
	sc := bufio.NewScanner(bytes.NewReader(raw))
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		var b streamBatch
		if json.Unmarshal(sc.Bytes(), &b) == nil && b.MessageID != "" {
			batches = append(batches, b)
		}
	}
	if len(batches) == 0 {
		return streamingReply{}, time.Time{}, false
	}
	last := batches[len(batches)-1].MessageID
	mine := batches[:0]
	for _, b := range batches {
		if b.MessageID == last {
			mine = append(mine, b)
		}
	}
	sort.SliceStable(mine, func(i, j int) bool { return mine[i].Index < mine[j].Index })
	var text strings.Builder
	final := false
	for _, b := range mine {
		text.WriteString(b.Delta)
		final = final || b.Final
	}
	return streamingReply{ID: last, Text: text.String(), Final: final}, st.ModTime(), true
}

// streamLandedPrefix: this many leading characters (whitespace folded) of
// the streamed text found at the start of the newest reply mean it landed.
const streamLandedPrefix = 2000

func foldSpace(s string) string { return strings.Join(strings.Fields(s), " ") }

// streamLanded: the transcript's newest reply of this turn starts with the
// streamed text. Prompts sent mid-turn (queued, 2026-12-03) are passed over:
// stopping at them left a landed reply streaming again at the thread's end,
// a second copy that re-entered with each tool call. A reply from before
// the turn began (turnStarted, ms) never counts.
func streamLanded(messages []chatMessage, text string, turnStarted int64) bool {
	want := []rune(foldSpace(text))
	if len(want) > streamLandedPrefix {
		want = want[:streamLandedPrefix]
	}
	for i := len(messages) - 1; i >= 0; i-- {
		m := messages[i]
		if m.Role != "assistant" {
			continue
		}
		if at, err := time.Parse(time.RFC3339Nano, m.TS); err == nil && turnStarted > 0 && at.UnixMilli() < turnStarted {
			return false
		}
		got := []rune(foldSpace(m.Text))
		return len(want) > 0 && len(got) >= len(want) && string(got[:len(want)]) == string(want)
	}
	return false
}

// streamFlushGrace: how long a finished reply stays streaming after the turn
// ended. Claude's Stop hook marks the entry done ~0.8 s before the reply's
// transcript line is written (2026-12-07); dropping the reply in that gap
// unmounted its bubble, and the line then inked in again from the start.
const streamFlushGrace = 10 * time.Second

// claudeStreaming: the reply streaming in session `e` now, or nil — while
// the turn runs (or, once complete, until its transcript line is written),
// written during it, and not in the transcript yet.
func claudeStreaming(transcript string, status string, turnStarted int64, messages []chatMessage, now time.Time) *streamingReply {
	reply, at, ok := readClaudeStream(claudeStreamPath(transcript))
	if !ok || strings.TrimSpace(reply.Text) == "" {
		return nil
	}
	if status != "running" && (!reply.Final || now.Sub(at) > streamFlushGrace) {
		return nil
	}
	if turnStarted > 0 && at.UnixMilli() < turnStarted {
		return nil
	}
	if turnStarted <= 0 && now.Sub(at) > 10*time.Minute {
		return nil
	}
	if streamLanded(messages, reply.Text, turnStarted) {
		return nil
	}
	reply.Text = strutil.Clip(reply.Text, 8000)
	return &reply
}
