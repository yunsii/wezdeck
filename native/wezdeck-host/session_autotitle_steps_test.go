package main

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func TestParseAutoTitleStep(t *testing.T) {
	cases := []struct {
		raw, title, step string
		act              autoTitleAction
	}{
		{"UNCHANGED\nSTEP: 修复 cdp 用例偶发失败", "", "修复 cdp 用例偶发失败", autoTitleUnchanged},
		{"UNCHANGED\nSTEP: UNCHANGED", "", "", autoTitleUnchanged},
		{"SHIFT: 更新 lark-cli 技能包\n\nSTEP：「核对技能包版本」。", "更新 lark-cli 技能包", "核对技能包版本", autoTitleShift},
		{"REFINE: 升级 i18n 并迁移 sqlite3\n步骤：起草上线反馈", "升级 i18n 并迁移 sqlite3", "起草上线反馈", autoTitleRefine},
		// step line first: the title is still the other line
		{"STEP: 核实生产已上线\nUNCHANGED", "", "核实生产已上线", autoTitleUnchanged},
		// old single-line output keeps working, no step
		{"sqlite3 迁移到 Node 内置模块", "sqlite3 迁移到 Node 内置模块", "", autoTitleShift},
		{"UNCHANGED\nSTEP: x", "", "", autoTitleUnchanged},
	}
	for _, tc := range cases {
		title, act, ok := parseAutoTitleOutput(tc.raw)
		if !ok || title != tc.title || act != tc.act {
			t.Errorf("parseAutoTitleOutput(%q) = (%q, %v, %v)", tc.raw, title, act, ok)
		}
		if got := parseAutoTitleStep(tc.raw); got != tc.step {
			t.Errorf("parseAutoTitleStep(%q) = %q, want %q", tc.raw, got, tc.step)
		}
	}
}

func TestAppendTitleStep(t *testing.T) {
	hist := []autoTitleHistoryItem{{Title: "优化会话自动标题"}}
	hist = appendTitleStep(hist, autoTitleStep{Title: "优化会话自动标题", At: 1})
	if len(hist[0].Steps) != 0 {
		t.Fatalf("a step equal to the goal must be skipped: %+v", hist[0].Steps)
	}
	hist = appendTitleStep(hist, autoTitleStep{Title: "梳理标题只剩一条的原因", At: 1, UserTurns: 1})
	hist = appendTitleStep(hist, autoTitleStep{Title: "梳理标题只剩一条原因", At: 2, UserTurns: 2})
	if s := hist[0].Steps; len(s) != 1 || s[0].Title != "梳理标题只剩一条原因" || s[0].At != 1 || s[0].UserTurns != 2 {
		t.Fatalf("a rewording must update the latest step in place: %+v", s)
	}
	// A → B → A: the return to A is not repeated
	hist = appendTitleStep(hist, autoTitleStep{Title: "为刘凤伟开通 avc 权限", At: 3})
	hist = appendTitleStep(hist, autoTitleStep{Title: "梳理标题只剩一条原因", At: 4})
	if got := sessionStepTitles(hist[0]); got != "梳理标题只剩一条原因 → 为刘凤伟开通 avc 权限" {
		t.Fatalf("A → B → A repeated: %q", got)
	}
	for i := 0; i < autoTitleMaxSteps+5; i++ {
		hist = appendTitleStep(hist, autoTitleStep{Title: fmt.Sprintf("第%d号完全不同的子任务%c", i, rune('甲'+i)), At: int64(10 + i)})
	}
	if n := len(hist[0].Steps); n != autoTitleMaxSteps {
		t.Fatalf("steps not capped: %d", n)
	}
}

func TestAutoTitleStepsFollowTheGoal(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", filepath.Join(dir, "titles.json"))
	id := "44444444-2222-3333-4444-555555555555"
	orig := runAutoTitleFunc
	defer func() { runAutoTitleFunc = orig }()
	replies := []string{
		"sqlite3 迁移到 Node 内置模块\nSTEP: 替换 sqlite3 调用",
		"UNCHANGED\nSTEP: 修复套件超时失败",
		"UNCHANGED\nSTEP: UNCHANGED",
		"UNCHANGED",                      // old-style reply: keeps the current step
		"更新 lark-cli 技能包\nSTEP: 核对技能包版本", // proposed once → pending
		"更新 lark-cli 技能包",                // confirmed shift without a step line
	}
	runAutoTitleFunc = func(context.Context, string) (string, string, error) {
		r := replies[0]
		replies = replies[1:]
		return r, "grok", nil
	}
	titler := newAutoTitler()
	run := func(turns int, trigger string) autoTitleEntry {
		prev, has := loadAutoTitles()[id]
		titler.runCandidate(context.Background(), autoTitleCandidate{
			id: id, agent: "agy", currentTitle: prev.Title, prev: prev, hasPrev: has, trigger: trigger,
			ctx: autoTitleContext{substantiveUsers: turns, digest: fmt.Sprint("d", turns)},
		})
		return loadAutoTitles()[id]
	}
	if e := run(1, "first_turn"); e.Subtitle != "替换 sqlite3 调用" || e.SubtitleAt == 0 {
		t.Fatalf("first step = %+v", e)
	}
	if e := run(3, "topic_shift"); e.Subtitle != "修复套件超时失败" {
		t.Fatalf("second step = %+v", e)
	}
	for _, turns := range []int{5, 7} {
		if e := run(turns, "topic_shift"); e.Subtitle != "修复套件超时失败" {
			t.Fatalf("UNCHANGED must keep the step (turns %d): %+v", turns, e)
		}
	}
	e := run(9, "topic_shift")
	if e.Pending != "更新 lark-cli 技能包" || e.Subtitle != "核对技能包版本" {
		t.Fatalf("pending shift = %+v", e)
	}
	if got := sessionStepTitles(e.History[0]); got != "替换 sqlite3 调用 → 修复套件超时失败 → 核对技能包版本" {
		t.Fatalf("steps under the first goal = %q", got)
	}
	e = run(11, "topic_shift")
	if e.Title != "更新 lark-cli 技能包" || e.Subtitle != "" {
		t.Fatalf("a new goal must drop the old step: %+v", e)
	}
	if len(e.History) != 2 || len(e.History[1].Steps) != 0 || len(e.History[0].Steps) != 3 {
		t.Fatalf("history = %+v", e.History)
	}
	if got := resolveSessionSubtitle(id, "", "agy"); got != "" {
		t.Fatalf("resolveSessionSubtitle = %q", got)
	}
	lockSessionTitle(id, "agy", "手动名")
	if got := resolveSessionSubtitle(id, "", "agy"); got != "" {
		t.Fatalf("manual title must hide the step: %q", got)
	}
}

func TestAutoTitleContextListsSteps(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	id := "55555555-2222-3333-4444-555555555555"
	path := writeClaudeTranscript(t, home, id,
		`{"type":"user","message":{"role":"user","content":"把 sqlite3 迁移到 Node 内置模块"}}`)
	hist := []autoTitleHistoryItem{{Title: "sqlite3 迁移到 Node 内置模块", Steps: []autoTitleStep{{Title: "替换 sqlite3 调用"}, {Title: "修复套件超时失败"}}}}
	p := buildAutoTitleContext(attention.Entry{}, path, "claude", "sqlite3 迁移到 Node 内置模块", hist).promptText
	if !strings.Contains(p, "Steps under the current title (2 in all; latest 2, oldest to newest): 替换 sqlite3 调用 → 修复套件超时失败") {
		t.Fatalf("prompt missing steps:\n%s", p)
	}
}

func sessionStepTitles(h autoTitleHistoryItem) string {
	var out []string
	for _, s := range h.Steps {
		out = append(out, s.Title)
	}
	return strings.Join(out, " → ")
}

func TestManualTitleGetsStepsOnly(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", filepath.Join(dir, "titles.json"))
	id := "66666666-2222-3333-4444-555555555555"
	lockSessionTitle(id, "agy", "组织管理")
	orig := runAutoTitleFunc
	defer func() { runAutoTitleFunc = orig }()
	var prompts []string
	replies := []string{
		"SHIFT: 别的标题\nSTEP: 处理入组织邀请", // a title answer is ignored
		"UNCHANGED\nSTEP: 处理入组织邀请",
		"UNCHANGED\nSTEP: 清理离职成员",
		"garbage without step",
	}
	runAutoTitleFunc = func(_ context.Context, p string) (string, string, error) {
		prompts = append(prompts, p)
		r := replies[0]
		replies = replies[1:]
		return r, "grok", nil
	}
	titler := newAutoTitler()
	run := func(turns int) autoTitleEntry {
		prev, has := loadAutoTitles()[id]
		ctx := manualStepPrompt(autoTitleContext{promptText: "Current title: 组织管理\n", substantiveUsers: turns, digest: fmt.Sprint("d", turns)}, "组织管理")
		trigger, ok := shouldAutoTitle(attention.Entry{}, prev, has, ctx, time.Now().Add(time.Hour))
		if !ok {
			t.Fatalf("manual session not evaluated (turns %d)", turns)
		}
		titler.runCandidate(context.Background(), autoTitleCandidate{
			id: id, agent: "agy", currentTitle: "组织管理", prev: prev, hasPrev: has, trigger: trigger, ctx: ctx,
		})
		return loadAutoTitles()[id]
	}
	e := run(2)
	if e.Title != "组织管理" || !e.Locked || e.Subtitle != "处理入组织邀请" || e.Pending != "" {
		t.Fatalf("step-only save changed the manual title: %+v", e)
	}
	if !strings.HasPrefix(prompts[0], "Title fixed by the user (keep it, answer UNCHANGED): 组织管理\n") {
		t.Fatalf("prompt = %q", prompts[0])
	}
	run(4)
	e = run(6)
	if e.Subtitle != "清理离职成员" || resolveSessionTitle(id, "", "agy") != "组织管理" {
		t.Fatalf("second step = %+v", e)
	}
	if e = run(8); e.Subtitle != "清理离职成员" || e.UserTurns != 8 {
		t.Fatalf("a reply without a step keeps the step: %+v", e)
	}
	hist := resolveSessionTitleHistory(id, "", "agy")
	if len(hist) != 1 || hist[0].Source != "manual" || sessionStepTitles(hist[0]) != "处理入组织邀请 → 清理离职成员" {
		t.Fatalf("history = %+v", hist)
	}
	if got := resolveSessionSubtitle(id, "", "agy"); got != "清理离职成员" {
		t.Fatalf("subtitle = %q", got)
	}
	// a new manual rename starts without a step
	lockSessionTitle(id, "agy", "组织成员管理")
	if got := resolveSessionSubtitle(id, "", "agy"); got != "" {
		t.Fatalf("rename kept the old step: %q", got)
	}
}

func TestManualStepNeedsCooldown(t *testing.T) {
	now := time.Now()
	ctx := autoTitleContext{substantiveUsers: 3, digest: "x", manual: true}
	// no stored entry yet (a Claude /rename): evaluate at once
	if trig, ok := shouldAutoTitle(attention.Entry{}, autoTitleEntry{}, false, ctx, now); !ok || trig != "first_turn" {
		t.Fatalf("first = %q %v", trig, ok)
	}
	// an entry without a stored title, just evaluated: wait like any other
	prev := autoTitleEntry{UpdatedAt: now.UnixMilli(), UserTurns: 2, LastDigest: "y"}
	if _, ok := shouldAutoTitle(attention.Entry{}, prev, true, ctx, now.Add(10*time.Second)); ok {
		t.Fatal("step-only evaluation ignored the cooldown")
	}
	// without manual, a locked entry is still skipped
	ctx.manual = false
	if _, ok := shouldAutoTitle(attention.Entry{}, autoTitleEntry{Locked: true, Title: "x"}, true, ctx, now.Add(time.Hour)); ok {
		t.Fatal("locked entry evaluated")
	}
}
