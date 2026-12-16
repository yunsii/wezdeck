package main

import (
	"fmt"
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
			got := tr.liveMonitors(c.agent, c.now)
			if len(got) != c.live {
				t.Fatalf("live = %+v, want %d", got, c.live)
			}
			if tr.messages[0].Pending == c.settled {
				t.Fatalf("pending = %v", tr.messages[0].Pending)
			}
			if c.live == 1 {
				merged := withMonitors(got, got)
				d := enrichBackground(merged, tr, "s")
				if len(d) != 1 || d[0].Type != "monitor" || d[0].Tool != "Monitor" || fmt.Sprint(d[0].Started) != ts {
					t.Fatalf("detail = %+v", d)
				}
			}
		})
	}
}
