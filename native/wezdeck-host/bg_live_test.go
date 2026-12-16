package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func monitorTranscript(lines ...string) *transcript {
	t := &transcript{format: "claude", tools: map[string]int{}}
	t.feed([]byte(strings.Join(lines, "\n") + "\n"))
	return t
}

// A Monitor is live from its start line until any of its ends: a stream end,
// a last event carrying the status, the expiry notice, TaskStop — or, with no
// line at all, its expiry or a newer agent process.
func TestLiveMonitors(t *testing.T) {
	start := time.Date(2026, 12, 16, 8, 9, 9, 0, time.UTC)
	ts := start.Format(time.RFC3339)
	begin := func(result string) []string {
		return []string{
			`{"type":"assistant","timestamp":"` + ts + `","message":{"role":"assistant","content":[{"type":"tool_use","id":"m1","name":"Monitor","input":{"description":"watch","command":"x"}}]}}`,
			`{"type":"user","timestamp":"` + ts + `","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"m1","content":` + jsonString(result) + `}]}}`,
		}
	}
	note := func(body string) string {
		return `{"type":"user","message":{"role":"user","content":` + jsonString("<task-notification>\n<task-id>mt1</task-id>\n"+body+"\n</task-notification>") + `}}`
	}
	const expiring = "Monitor started (task mt1, expires in 30m unless the source ends first)."
	soon := start.Add(5 * time.Minute)
	cases := []struct {
		name    string
		result  string
		more    []string
		agent   time.Time
		now     time.Time
		live    int
		settled bool
	}{
		{name: "running", result: expiring, more: []string{note("<event>step 1</event>")}, now: soon, live: 1},
		{name: "agent older", result: expiring, agent: start.Add(-time.Hour), now: soon, live: 1},
		{name: "stream ended", result: expiring, more: []string{note("<status>completed</status>\n<summary>Monitor stream ended</summary>")}, now: soon, settled: true},
		{name: "ended with an event", result: expiring, more: []string{note("<status>completed</status>\n<summary>Monitor stream ended</summary>\n<event>last</event>")}, now: soon, settled: true},
		{name: "expiry notice", result: expiring, more: []string{note("<event>[Monitor expired after 30m with 3 events delivered. Re-arm it if you still need the watch.]</event>")}, now: soon, settled: true},
		{name: "TaskStop", result: expiring, more: []string{
			`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"s1","name":"TaskStop","input":{"task_id":"mt1"}}]}}`,
			`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"s1","content":` + jsonString(`{"message":"Successfully stopped task: mt1 (x)","task_id":"mt1"}`) + `}]}}`,
		}, now: soon, settled: true},
		{name: "past expiry, no notice", result: expiring, now: start.Add(31 * time.Minute)},
		{name: "agent restarted", result: expiring, agent: start.Add(time.Minute), now: soon},
		{name: "no expiry, agent known", result: "Monitor started (task mt1).", agent: start.Add(-time.Hour), now: soon, live: 1},
		{name: "no expiry, agent unknown", result: "Monitor started (task mt1).", now: soon},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			tr := monitorTranscript(append(begin(c.result), c.more...)...)
			got := tr.liveTasks(false, c.agent, c.now)
			if len(got) != c.live {
				t.Fatalf("live = %+v, want %d", got, c.live)
			}
			if tr.messages[0].Pending == c.settled {
				t.Fatalf("pending = %v", tr.messages[0].Pending)
			}
			if c.live == 1 {
				merged := withLiveTasks(got, got)
				d := enrichBackground(merged, tr, "s")
				if len(d) != 1 || d[0].Type != "monitor" || d[0].Tool != "Monitor" || fmt.Sprint(d[0].Started) != ts {
					t.Fatalf("detail = %+v", d)
				}
			}
		})
	}
}

// A shell shows mid-turn however it got to the background, and goes when its
// output says it exited, before the queued notification arrives.
func TestLiveShells(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT", root)
	sid := "0f3c2b1a-1111-2222-3333-444455556666"
	dir := filepath.Join(root, "claude-1000", "proj", sid, "tasks")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	agent, now := start.Add(-time.Hour), start.Add(3*time.Hour)
	for _, result := range []string{
		"Command running in background with ID: sh1. Output is being written to: /tmp/x",
		"Command was manually backgrounded by user with ID: sh1. Output is being written to: /tmp/x",
		"Command did not complete within its 120s timeout and was moved to the background (ID: sh1).",
		"Command was moved to the background (ID: sh1) so that a message that arrived while it was running can reach you",
	} {
		tr := monitorTranscript(
			`{"type":"assistant","timestamp":"2026-12-16T08:00:00Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"make"}}]}}`,
			`{"type":"user","timestamp":"2026-12-16T08:00:00Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"b1","content":`+jsonString(result)+`}]},"toolUseResult":{"stdout":"","backgroundTaskId":"sh1"}}`)
		if got := tr.liveTasks(false, agent, now); len(got) != 0 {
			t.Fatalf("after the turn the hook lists shells: %+v", got)
		}
		if got := tr.liveTasks(true, time.Time{}, now); len(got) != 0 {
			t.Fatalf("unbounded shell: %+v", got)
		}
		if got := tr.liveTasks(true, start.Add(time.Minute), now); len(got) != 0 {
			t.Fatalf("agent restarted: %+v", got)
		}
		live := tr.liveTasks(true, agent, now)
		if len(live) != 1 || live[0].ID != "sh1" || live[0].Type != "shell" {
			t.Fatalf("%q: live = %+v", result, live)
		}
		for out, want := range map[string]int{
			"building\n":                          1,
			"grep: [exited with code 0] quoted\n": 1,
			"built\n\n[exited with code 0]\n":     0,
			"built\n[killed]\n":                   0,
		} {
			if err := os.WriteFile(filepath.Join(dir, "sh1.output"), []byte(out), 0o600); err != nil {
				t.Fatal(err)
			}
			if got := dropExited(enrichBackground(live, tr, sid), 0); len(got) != want {
				t.Fatalf("output %q: %+v", out, got)
			}
		}
	}
}

// The list card's Monitors come from the transcript file; one untouched for
// longer than a Monitor can live is not read.
func TestListMonitors(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	ts := time.Now().UTC().Format(time.RFC3339)
	body := `{"type":"assistant","timestamp":"` + ts + `","message":{"role":"assistant","content":[{"type":"tool_use","id":"m1","name":"Monitor","input":{"command":"x"}}]}}` + "\n" +
		`{"type":"user","timestamp":"` + ts + `","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"m1","content":"Monitor started (task mt1, expires in 30m)."}]}}` + "\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := listMonitors(path, 0); len(got) != 1 || got[0].ID != "mt1" || got[0].Type != "monitor" {
		t.Fatalf("live = %+v", got)
	}
	old := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	if got := listMonitors(path, 0); len(got) != 0 {
		t.Fatalf("stale = %+v", got)
	}
}
