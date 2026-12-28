package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func agyTaskRows(id, description, ts string) string {
	return `{"type":"PLANNER_RESPONSE","created_at":"` + ts + `","tool_calls":[{"name":"run_command","args":{"CommandLine":"pnpm check","toolSummary":"Run checks"}}]}` + "\n" +
		`{"type":"GENERIC","status":"RUNNING","created_at":"` + ts + `","content":` +
		jsonString("Created At: x\nTool is running as a background task with task id: sid/"+id+"\nTask Description: "+description+"\nTask logs are available at: file:///x") + `}` + "\n"
}

func agyTaskNote(id, content string) string {
	return `{"type":"SYSTEM_MESSAGE","status":"DONE","content":` +
		jsonString("<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=sid/"+id+" priority=MESSAGE_PRIORITY_HIGH content="+content+"\n</SYSTEM_MESSAGE>") + `}` + "\n"
}

// 2026-12-28: a finished agy turn stayed 运行中 with nothing named while a
// command it had backgrounded was still up.
func TestAgyLiveTasks(t *testing.T) {
	start := time.Date(2026, 12, 28, 7, 55, 1, 0, time.UTC)
	ts, older := start.Format(time.RFC3339), start.Add(-time.Hour)
	shell := agyTaskRows("task-5", "pnpm check", ts)
	timer := agyTaskRows("task-5", "Timer: 1m 30s, Prompt: look again", ts)
	cases := []struct {
		name  string
		rows  string
		agent time.Time
		after time.Duration
		kind  string // "" = none live
	}{
		{"running", shell, older, time.Hour, "shell"},
		{"still running notice", shell + agyTaskNote("task-5", "Background command is still running after 180s: pnpm check"), older, time.Hour, "shell"},
		{"another task ended", shell + agyTaskNote("task-55", `Task id "sid/task-55" finished with result:`), older, time.Hour, "shell"},
		{"finished", shell + agyTaskNote("task-5", `Task id "sid/task-5" finished with result:`), older, time.Hour, ""},
		{"canceled", shell + agyTaskNote("task-5", `Task id "sid/task-5" was canceled with result:`), older, time.Hour, ""},
		{"agy restarted", shell, start.Add(time.Minute), time.Hour, ""},
		{"timer", timer, older, time.Minute, "timer"},
		{"timer fired", timer + agyTaskNote("task-5", "look again"), older, time.Minute, ""},
		{"timer dropped silently", timer, older, 5 * time.Minute, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			tr := &transcript{format: "agy", tools: map[string]int{}}
			tr.feed([]byte(c.rows))
			got := tr.liveTasks(true, c.agent, start.Add(c.after))
			if c.kind == "" {
				if len(got) != 0 {
					t.Fatalf("live = %+v, want none", got)
				}
				return
			}
			if len(got) != 1 || got[0].ID != "task-5" || got[0].Type != c.kind {
				t.Fatalf("live = %+v, want one %s", got, c.kind)
			}
		})
	}
}

func TestAgyTaskDetail(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT", t.TempDir())
	sid := "0f3c2b1a-1111-2222-3333-444455556666"
	dir := filepath.Join(home, ".gemini", "antigravity-cli", "brain", sid, ".system_generated", "tasks")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "task-5.log"), []byte("one\r\ntwo\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	tr := &transcript{format: "agy", tools: map[string]int{}}
	tr.feed([]byte(agyTaskRows("task-5", "pnpm check", "2026-12-28T07:55:01Z")))
	d := enrichBackground([]attention.BgTask{{ID: "task-5", Type: "shell"}}, tr, sid)[0]
	if d.Tool != "run_command" || !strings.Contains(d.Label, "Run checks") || d.Command == "" ||
		d.Started != "2026-12-28T07:55:01Z" || strings.Join(d.Tail, "|") != "one|two" {
		t.Fatalf("detail = %+v", d)
	}
}
