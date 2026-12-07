package main

import "testing"

// A Skill / TaskStop / SendMessage row named only the tool; what it acted on
// showed after a tap. Each now names its target on the row itself.
func TestToolSummaryNamesTheTarget(t *testing.T) {
	cases := []struct {
		name  string
		input map[string]any
		want  string
	}{
		{"Skill", map[string]any{"skill": "cnb-invite"}, "Skill cnb-invite"},
		{"Skill", map[string]any{"skill": "coco-commit", "args": "fix typo\nmore"}, "Skill coco-commit fix typo"},
		{"TaskStop", map[string]any{"task_id": "b7k2"}, "TaskStop b7k2"},
		{"SendMessage", map[string]any{"to": "reviewer", "summary": "看一下 diff", "message": "long"}, "SendMessage → reviewer · 看一下 diff"},
		{"SubagentHandback", map[string]any{"message": "done: 3 files"}, "SubagentHandback done: 3 files"},
		{"ScheduleWakeup", map[string]any{"stop": true}, "ScheduleWakeup stop"},
		{"ScheduleWakeup", map[string]any{"prompt": "/loop check", "delaySeconds": 60.0}, "ScheduleWakeup /loop check"},
		{"PushNotification", map[string]any{"message": "build done"}, "PushNotification build done"},
		{"ListAgents", map[string]any{}, "ListAgents"},
		{"Read", map[string]any{"file_path": "/a/b.go", "message": "x"}, "Read /a/b.go"},
	}
	for _, c := range cases {
		if got := toolSummary(c.name, c.input); got != c.want {
			t.Errorf("%s %v: got %q want %q", c.name, c.input, got, c.want)
		}
	}
}
