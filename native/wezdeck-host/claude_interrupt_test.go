package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func claudeRow(kind, ts, content string, side bool) string {
	sc := "false"
	if side {
		sc = "true"
	}
	return `{"type":"` + kind + `","isSidechain":` + sc + `,"timestamp":"` + ts + `","message":{"role":"` + kind + `","content":` + content + `}}`
}

const interruptText = `[{"type":"text","text":"[Request interrupted by user]"}]`

func TestLastClaudeInterrupt(t *testing.T) {
	at := time.Date(2026, 12, 21, 9, 22, 36, 270e6, time.UTC)
	ts := at.Format(time.RFC3339Nano)
	cases := []struct {
		name string
		rows []string
		want int64
	}{
		{"interrupt is newest", []string{claudeRow("assistant", ts, `[]`, false), claudeRow("user", ts, interruptText, false)}, at.UnixMilli()},
		{"tool-use variant", []string{claudeRow("user", ts, `"[Request interrupted by user for tool use]"`, false)}, at.UnixMilli()},
		{"answered after interrupt", []string{claudeRow("user", ts, interruptText, false), claudeRow("assistant", ts, `[]`, false)}, 0},
		{"new prompt after interrupt", []string{claudeRow("user", ts, interruptText, false), claudeRow("user", ts, `"回复吧"`, false)}, 0},
		{"sidechain rows ignored", []string{claudeRow("user", ts, interruptText, false), claudeRow("assistant", ts, `[]`, true)}, at.UnixMilli()},
		{"non-chat rows ignored", []string{claudeRow("user", ts, interruptText, false), `{"type":"api-request","timestamp":"` + ts + `"}`}, at.UnixMilli()},
		{"plain prompt", []string{claudeRow("user", ts, `"hi"`, false)}, 0},
	}
	for _, c := range cases {
		if got := lastClaudeInterrupt([]byte(strings.Join(c.rows, "\n")+"\n"), false); got != c.want {
			t.Errorf("%s: got %d want %d", c.name, got, c.want)
		}
	}
}

func TestTerminalInterruptSettlesRunningClaudeTurn(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	sid := "11111111-2222-3333-4444-555555555555"
	dir := filepath.Join(home, ".claude", "projects", "-tmp-x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, sid+".jsonl")
	turn := time.Date(2026, 12, 21, 9, 22, 23, 0, time.UTC)
	write := func(rows ...string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(strings.Join(rows, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		// Same-size rewrites inside one mtime tick must not hit a stale cache.
		claudeInterruptCache.Delete(path)
	}
	e := attention.Entry{SessionID: sid, Status: "running", TurnStarted: turn.UnixMilli()}

	write(claudeRow("user", turn.Format(time.RFC3339Nano), `"回复吧"`, false),
		claudeRow("user", turn.Add(13*time.Second).Format(time.RFC3339Nano), interruptText, false))
	if !sessionInterrupted(e, "") {
		t.Fatal("terminal Esc left the running turn unsettled")
	}

	// Prompt hook landed before the new prompt row: the old interrupt must
	// not settle the new turn.
	next := attention.Entry{SessionID: sid, Status: "running", TurnStarted: turn.Add(time.Minute).UnixMilli()}
	if sessionInterrupted(next, "") {
		t.Fatal("an earlier interrupt settled a newer turn")
	}

	if sessionInterrupted(attention.Entry{SessionID: sid, Status: "running", RunningKind: "background", TurnStarted: turn.UnixMilli()}, "") {
		t.Fatal("background-only entry is not a turn to settle")
	}

	write(claudeRow("user", turn.Add(13*time.Second).Format(time.RFC3339Nano), interruptText, false),
		claudeRow("assistant", turn.Add(20*time.Second).Format(time.RFC3339Nano), `[]`, false))
	if sessionInterrupted(e, "") {
		t.Fatal("turn resumed after the interrupt was reported settled")
	}
}

func TestInterruptSettlesWaitingClaudePrompt(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	sid := "11111111-2222-3333-4444-666666666666"
	dir := filepath.Join(home, ".claude", "projects", "-tmp-x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	asked := time.Date(2026, 12, 29, 12, 33, 46, 0, time.UTC)
	row := claudeRow("user", asked.Add(time.Minute).Format(time.RFC3339Nano), interruptText, false)
	if err := os.WriteFile(filepath.Join(dir, sid+".jsonl"), []byte(row+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	e := attention.Entry{SessionID: sid, Status: "waiting", WaitingKind: "permission_prompt",
		TS: asked.UnixMilli(), TurnStarted: asked.Add(-time.Minute).UnixMilli()}
	if !sessionInterrupted(e, "") {
		t.Fatal("Esc on a prompt left the session waiting")
	}
	// A background subagent can ask after the main turn was interrupted.
	e.TS = asked.Add(2 * time.Minute).UnixMilli()
	if sessionInterrupted(e, "") {
		t.Fatal("an interrupt older than the prompt dismissed it")
	}
	if got := settleInterrupted(e); got.Status != "idle" || got.WaitingKind != "" || got.RunningKind != "" {
		t.Fatalf("settled entry keeps its prompt: %+v", got)
	}
}
