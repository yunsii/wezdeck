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
	// a reply of an earlier prompt never counts
	before := []chatMessage{{Role: "assistant", Text: "1. Mercury is closest.\n2. Venus spins backwards."}, {Role: "user", Text: "again"}}
	if got := claudeStreaming(transcript, "running", 0, before, time.Now()); got == nil {
		t.Fatal("reply of an earlier prompt hid this one")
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
