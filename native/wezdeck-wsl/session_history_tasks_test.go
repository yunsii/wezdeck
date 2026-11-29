package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHistoryTasksUsesBoundedCodexHeadAndTail(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	user := func(text string) string {
		return `{"type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"` + text + `"}]}}` + "\n"
	}
	body := user("先排查会话列表") + user("# AGENTS.md instructions for repo") +
		`{"type":"event_msg","payload":{"type":"agent_message","message":"` + strings.Repeat("x", 1100000) + `"}}` + "\n" +
		user("可以") + user("修复 Web 会话切换") + user("验证新进程恢复") + user("检查任务轨迹显示")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	tasks, source := historyTasks("test-codex-history", path, "codex")
	if source != "prompts" || len(tasks) != 4 || tasks[0].Text != "先排查会话列表" ||
		tasks[3].Text != "检查任务轨迹显示" {
		t.Fatalf("bounded Codex task excerpts: source=%s tasks=%+v", source, tasks)
	}
}

func TestHistoryTasksReadsGrokUserContent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "chat_history.jsonl")
	body := `{"type":"user","content":"排查 Grok 历史归属"}` + "\n" +
		`{"type":"assistant","content":"done"}` + "\n" +
		`{"type":"user","content":"检查会话切换可交互"}` + "\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	tasks, source := historyTasks("test-grok-history", path, "grok")
	if source != "prompts" || len(tasks) != 2 || tasks[0].Text != "排查 Grok 历史归属" ||
		tasks[1].Text != "检查会话切换可交互" {
		t.Fatalf("Grok task excerpts: source=%s tasks=%+v", source, tasks)
	}
}
