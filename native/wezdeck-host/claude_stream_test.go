package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeStream(t *testing.T, dir, id string, lines ...string) string {
	t.Helper()
	t.Setenv("WEZDECK_CLAUDE_STREAM_DIR", dir)
	if err := os.WriteFile(filepath.Join(dir, id+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(t.TempDir(), id+".jsonl") // the transcript it belongs to
}

// batch lines as message-stream.sh keeps them (captured from Claude Code 2.1.335)
const (
	batch0 = `{"session_id":"s1","hook_event_name":"MessageDisplay","turn_id":"t","message_id":"m2","index":0,"final":false,"delta":"1. Mercury is closest.\n"}`
	batch1 = `{"session_id":"s1","hook_event_name":"MessageDisplay","turn_id":"t","message_id":"m2","index":1,"final":false,"delta":"2. Venus spins backwards.\n"}`
	oldMsg = `{"session_id":"s1","hook_event_name":"MessageDisplay","turn_id":"t","message_id":"m1","index":3,"final":true,"delta":"stale"}`
)

func TestClaudeStreamingJoinsTheNewestMessage(t *testing.T) {
	transcript := writeStream(t, t.TempDir(), "s1", oldMsg, batch1, batch0)
	got := claudeStreaming(transcript, "running", 0, nil, time.Now())
	if got == nil || got.ID != "m2" || got.Text != "1. Mercury is closest.\n2. Venus spins backwards." {
		t.Fatalf("streaming = %+v", got)
	}
}

func TestClaudeStreamingStopsOnceTheTranscriptHoldsIt(t *testing.T) {
	transcript := writeStream(t, t.TempDir(), "s1", batch0, batch1)
	landed := []chatMessage{
		{Role: "user", Text: "facts"},
		{Role: "assistant", Text: "1. Mercury is closest.\n2. Venus spins backwards.\n3. Earth has life."},
	}
	if got := claudeStreaming(transcript, "running", 0, landed, time.Now()); got != nil {
		t.Fatalf("landed reply still streaming: %+v", got)
	}
	// the previous reply of this turn does not hide the new one
	earlier := []chatMessage{{Role: "user", Text: "facts"}, {Role: "assistant", Text: "Let me list them."}, {Role: "tool", Tool: "Read"}}
	if got := claudeStreaming(transcript, "running", 0, earlier, time.Now()); got == nil {
		t.Fatal("new reply hidden by an earlier one")
	}
	// a prompt queued mid-turn after the reply landed: still landed (it used
	// to come back as a second copy at the thread's end)
	queued := append(append([]chatMessage(nil), landed...), chatMessage{Role: "tool", Tool: "Bash"},
		chatMessage{Role: "user", Text: "also check the CDN"}, chatMessage{Role: "tool", Tool: "Bash"})
	if got := claudeStreaming(transcript, "running", 0, queued, time.Now()); got != nil {
		t.Fatalf("landed reply streaming again after a queued prompt: %+v", got)
	}
	// a reply from before this turn began never counts
	turn := time.Now().Add(-time.Second)
	old := turn.Add(-time.Minute).UTC().Format(time.RFC3339Nano)
	before := []chatMessage{{Role: "assistant", TS: old, Text: "1. Mercury is closest.\n2. Venus spins backwards."}, {Role: "user", Text: "again"}}
	if got := claudeStreaming(transcript, "running", turn.UnixMilli(), before, time.Now()); got == nil {
		t.Fatal("reply of an earlier turn hid this one")
	}
}

func TestClaudeStreamingOnlyWhileItsTurnRuns(t *testing.T) {
	transcript := writeStream(t, t.TempDir(), "s1", batch0)
	if got := claudeStreaming(transcript, "done", 0, nil, time.Now()); got != nil {
		t.Fatalf("finished turn streaming: %+v", got)
	}
	// written before this turn began: the last turn's reply
	future := time.Now().Add(time.Minute).UnixMilli()
	if got := claudeStreaming(transcript, "running", future, nil, time.Now()); got != nil {
		t.Fatalf("earlier turn's stream shown: %+v", got)
	}
	if got := claudeStreaming(filepath.Join(t.TempDir(), "none.jsonl"), "running", 0, nil, time.Now()); got != nil {
		t.Fatalf("no stream file: %+v", got)
	}
}

// The Stop hook marks the turn done ~0.8 s before the reply's transcript
// line is written (2026-12-07): a finished reply keeps streaming through
// that gap, so its bubble is not dropped and inked in again from the start.
func TestClaudeStreamingBridgesTheTranscriptFlush(t *testing.T) {
	final := `{"session_id":"s1","hook_event_name":"MessageDisplay","turn_id":"t","message_id":"m2","index":2,"final":true,"delta":"3. Earth has life."}`
	transcript := writeStream(t, t.TempDir(), "s1", batch0, batch1, final)
	earlier := []chatMessage{{Role: "user", Text: "facts"}, {Role: "assistant", Text: "Let me list them."}}
	if got := claudeStreaming(transcript, "done", 0, earlier, time.Now()); got == nil || !got.Final {
		t.Fatalf("finished reply dropped before its transcript line: %+v", got)
	}
	landed := append(earlier, chatMessage{Role: "assistant", Text: "1. Mercury is closest.\n2. Venus spins backwards.\n3. Earth has life."})
	if got := claudeStreaming(transcript, "done", 0, landed, time.Now()); got != nil {
		t.Fatalf("landed reply still streaming: %+v", got)
	}
	if got := claudeStreaming(transcript, "done", 0, earlier, time.Now().Add(time.Minute)); got != nil {
		t.Fatalf("a line that never landed streams forever: %+v", got)
	}
}
