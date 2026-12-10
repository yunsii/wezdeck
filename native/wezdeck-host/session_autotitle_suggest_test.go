package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func TestParseAutoTitleSuggestions(t *testing.T) {
	raw := "```\n1. 推进 upload-r2 重试上线\n2) 「仓库分支治理与上线跟进」\nSTEP: 核实测试环境\n3、落地仓库分支重置 Web 应用\n推进 upload-r2 重试上线\nREFINE: 盘点并上线待发分支。\nUNCHANGED\n第五个多余候选\n```"
	got := parseAutoTitleSuggestions(raw, "落地仓库分支重置 Web 应用")
	want := []string{"推进 upload-r2 重试上线", "仓库分支治理与上线跟进", "盘点并上线待发分支"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("suggestions = %q, want %q", got, want)
	}
	if got := parseAutoTitleSuggestions("UNCHANGED\n__PROVIDER_UNAVAILABLE__\n", ""); len(got) != 0 {
		t.Fatalf("junk output gave %q", got)
	}
}

func TestRetitlePromptLeadsWithGuidance(t *testing.T) {
	ctx := retitlePrompt(autoTitleContext{promptText: "Current title: x\n"}, "  现在主线是 upload 重试上线 ")
	want := "The user asked to re-title this session now.\nUser guidance (follow it): 现在主线是 upload 重试上线\nCurrent title: x\n"
	if ctx.promptText != want {
		t.Fatalf("prompt = %q", ctx.promptText)
	}
	if p := retitlePrompt(autoTitleContext{promptText: "Current title: x\n"}, "").promptText; strings.Contains(p, "User guidance") {
		t.Fatalf("empty hint leaked a guidance line: %q", p)
	}
}

// A title named long ago: the opening turns no longer anchor the decision; the
// prompt says when the title was named and lists the recent steps instead.
func TestAutoTitleContextDropsOpeningForOldTitle(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	id := "77777777-2222-3333-4444-555555555555"
	var rows []string
	add := func(text string) {
		b, _ := json.Marshal(map[string]any{"type": "user", "message": map[string]any{"role": "user", "content": text}})
		rows = append(rows, string(b))
	}
	add("重置仓库开发分支到 origin/HEAD")
	for i := 0; i < 30; i++ {
		add(fmt.Sprintf("第 %d 个分支：看看 upload-r2-5xx-retry 能不能上线", i+1))
	}
	path := writeClaudeTranscript(t, home, id, rows...)
	var steps []autoTitleStep
	for i := 0; i < 12; i++ {
		steps = append(steps, autoTitleStep{Title: fmt.Sprintf("步骤%d", i+1)})
	}
	hist := []autoTitleHistoryItem{{Title: "落地仓库分支重置 Web 应用", UserTurns: 3, Steps: steps}}
	p := buildAutoTitleContext(attention.Entry{}, path, "claude", "落地仓库分支重置 Web 应用", hist).promptText
	if strings.Contains(p, "How the session started") || strings.Contains(p, "origin/HEAD") {
		t.Errorf("old title still shows the opening turns:\n%s", p)
	}
	for _, want := range []string{
		"The current title was set at user turn 3; 28 user turns since.",
		"Steps under the current title (12 in all; latest 8, oldest to newest): 步骤5 → ",
		"步骤12",
	} {
		if !strings.Contains(p, want) {
			t.Errorf("prompt missing %q:\n%s", want, p)
		}
	}
}

// Picking a candidate hands a manual name back and records a guided title the
// auto-titler keeps going from (not a lock).
func TestApplyGuidedTitle(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", filepath.Join(home, "titles.json"))
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	id := "88888888-2222-3333-4444-555555555555"
	user := func(s string) string {
		return fmt.Sprintf(`{"type":"user","message":{"role":"user","content":%q}}`, s)
	}
	path := writeClaudeTranscript(t, home, id, user("重置仓库开发分支"), user("看看 upload-r2-5xx-retry 能不能上线"))
	if err := saveAutoTitleEntry(id, autoTitleEntry{Title: "落地仓库分支重置 Web 应用", Agent: "claude", UpdatedAt: 1, UserTurns: 1}); err != nil {
		t.Fatal(err)
	}
	lockSessionTitle(id, "claude", "我起的名字")
	if got := manualSessionTitle(id, path, "claude"); got != "我起的名字" {
		t.Fatalf("lock = %q", got)
	}

	res, err := updateAutoTitle(json.RawMessage(`{"op":"apply","session_id":"` + id + `","title":" 「推进 upload-r2 重试上线」 "}`))
	if err != nil {
		t.Fatal(err)
	}
	if res.(map[string]any)["title"] != "推进 upload-r2 重试上线" {
		t.Fatalf("result = %+v", res)
	}
	if got := manualSessionTitle(id, path, "claude"); got != "" {
		t.Fatalf("still manual after apply: %q", got)
	}
	if got := resolveSessionTitle(id, path, "claude"); got != "推进 upload-r2 重试上线" {
		t.Fatalf("title = %q", got)
	}
	e := loadAutoTitles()[id]
	if e.Locked || e.UserTurns != 2 || e.LastDigest == "" {
		t.Fatalf("entry = %+v", e)
	}
	last := e.History[len(e.History)-1]
	if last.Title != "推进 upload-r2 重试上线" || last.Source != "guided" {
		t.Fatalf("history = %+v", e.History)
	}

	if _, err := updateAutoTitle(json.RawMessage(`{"op":"apply","session_id":"` + id + `","title":"x"}`)); err == nil {
		t.Fatal("one-rune title accepted")
	}
	if _, err := updateAutoTitle(json.RawMessage(`{"op":"suggest","session_id":"../etc"}`)); err == nil {
		t.Fatal("bad session id accepted")
	}
}
