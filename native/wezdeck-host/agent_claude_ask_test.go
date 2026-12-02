package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestPendingClaudeElicitation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	ask := `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"AskUserQuestion","input":{"questions":[{"question":"默认首页？","header":"首页","multiSelect":false,"options":[{"label":"会话","description":"d"},{"label":"工单"}]},{"question":"节奏？","header":"节奏","options":[{"label":"分三次"},{"label":"一次"}]}]}}]}}` + "\n"
	os.WriteFile(path, []byte(`{"type":"user","message":{"content":"hi"}}`+"\n"+ask), 0o600)
	el := pendingClaudeElicitation(path)
	if el == nil || el.ToolCallID != "toolu_1" || len(el.Questions) != 2 {
		t.Fatalf("pending ask: %+v", el)
	}
	if q := el.Questions[0]; q.Header != "首页" || len(q.Options) != 2 || q.Options[0].Description != "d" {
		t.Fatalf("question 0: %+v", q)
	}
	answer := `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]}}` + "\n"
	os.WriteFile(path, []byte(ask+answer), 0o600)
	if el := pendingClaudeElicitation(path); el != nil {
		t.Fatalf("answered ask still pending: %+v", el)
	}
	if pendingClaudeElicitation(filepath.Join(dir, "missing.jsonl")) != nil {
		t.Fatal("missing transcript")
	}
}

func TestPendingClaudeElicitationPreview(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	ask := `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_p","name":"AskUserQuestion","input":{"questions":[{"question":"怎么发？","header":"发送","multiSelect":false,"options":[{"label":"直接发","preview":"标题：邀请"},{"label":"先不发"}]},{"question":"节奏？","options":[{"label":"一次"},{"label":"两次","preview":"  "}]}]}}]}}` + "\n"
	os.WriteFile(path, []byte(ask), 0o600)
	el := pendingClaudeElicitation(path)
	if el == nil || len(el.Questions) != 2 {
		t.Fatalf("pending ask: %+v", el)
	}
	if !el.Questions[0].HasPreview {
		t.Fatal("question with a preview option must say so: the phone has to press Enter after the digit")
	}
	if el.Questions[1].HasPreview {
		t.Fatal("a blank preview is no preview")
	}
	if got := el.Questions[0].Options[0].Preview; got != "标题：邀请" {
		t.Fatalf("the preview itself reaches the phone (the question says \"the version on the right\"): %q", got)
	}
}

// The timeline row of an AskUserQuestion call expands to the questions,
// options and previews — it used to expand to nothing.
func TestAskToolTimelineBody(t *testing.T) {
	input := map[string]any{}
	_ = json.Unmarshal([]byte(`{"questions":[{"question":"给 Gavin 的消息用右边这版？","header":"发送","options":[{"label":"就发这版","description":"以你的身份发","preview":"Hi Gavin\n第二行"},{"label":"先不发"}]}]}`), &input)
	if got := toolSummary("AskUserQuestion", input); got != "AskUserQuestion 给 Gavin 的消息用右边这版？" {
		t.Fatalf("summary: %q", got)
	}
	want := "[发送] 给 Gavin 的消息用右边这版？\n  1. 就发这版\n     以你的身份发\n     │ Hi Gavin\n     │ 第二行\n  2. 先不发"
	if got := toolBody("AskUserQuestion", input); got != want {
		t.Fatalf("body:\n%s\nwant:\n%s", got, want)
	}
	agy := map[string]any{}
	_ = json.Unmarshal([]byte(`{"questions":[{"question":"Which mode?","options":["Auto","Manual"]}]}`), &agy)
	if got := toolBody("ask_question", agy); got != "Which mode?\n  1. Auto\n  2. Manual" {
		t.Fatalf("agy body: %q", got)
	}
	if got := toolSummary("ask_question", agy); got != "ask_question Which mode?" {
		t.Fatalf("agy summary: %q", got)
	}
}

func TestAskReviewing(t *testing.T) {
	if !askReviewing("Review your answers\n\n● 默认首页？ → 会话\n\nReady to submit your answers?\n❯ 1. Submit answers\n  2. Cancel") {
		t.Fatal("review page")
	}
	if askReviewing("☐ 首页  ☐ 节奏  ✔ Submit\n\n默认首页？\n❯ 1. 会话") {
		t.Fatal("question page is not review")
	}
}
