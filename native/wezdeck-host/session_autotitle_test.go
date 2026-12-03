package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func TestIsSubstantivePrompt(t *testing.T) {
	trivial := []string{"", " ", "可以", "继续", "修复", "上线", "ok", "OK!", "yes", "好。", "<task-notification>x</task-notification>", "/rename foo", "abc"}
	for _, s := range trivial {
		if isSubstantivePrompt(s) {
			t.Errorf("expected trivial/non-substantive for %q", s)
		}
	}
	real := []string{
		"现在会话列表标题不能及时反映在做什么，能否加后台自动更新",
		"fix the avatar icon clipping on dark theme",
		"排查 relay 鉴权逻辑",
	}
	for _, s := range real {
		if !isSubstantivePrompt(s) {
			t.Errorf("expected substantive for %q", s)
		}
	}
}

func TestParseAutoTitleOutput(t *testing.T) {
	cases := []struct {
		raw    string
		want   string
		action autoTitleAction
		valid  bool
	}{
		{"消除会话交互卡等待态抖动", "消除会话交互卡等待态抖动", autoTitleShift, true},
		{"SHIFT: 新增无损合并发布队列", "新增无损合并发布队列", autoTitleShift, true},
		{"REFINE: 优化交互卡等待态零抖动", "优化交互卡等待态零抖动", autoTitleRefine, true},
		{"refine：修复深色模式图标裁剪", "修复深色模式图标裁剪", autoTitleRefine, true},
		{"标题：「修复深色模式确认按钮图标」。\n多余解释", "修复深色模式确认按钮图标", autoTitleShift, true},
		{"```\nTitle: \"Harden runtime HTTP access\"\n```", "Harden runtime HTTP access", autoTitleShift, true},
		{"UNCHANGED", "", autoTitleUnchanged, true},
		{"KEEP", "", autoTitleUnchanged, true},
		{"unchanged (still same task)", "", autoTitleUnchanged, true},
		{"__PROVIDER_UNAVAILABLE__", "", autoTitleShift, false},
		{"Error: timeout", "", autoTitleShift, false},
		{"我先根据会话规则写一条简洁标题，并写入计划文件供确认", "", autoTitleShift, false},
		{"", "", autoTitleShift, false},
		{"a", "", autoTitleShift, false},
	}
	for _, tc := range cases {
		got, act, ok := parseAutoTitleOutput(tc.raw)
		if got != tc.want || act != tc.action || ok != tc.valid {
			t.Errorf("parseAutoTitleOutput(%q) = (%q, %v, %v), want (%q, %v, %v)",
				tc.raw, got, act, ok, tc.want, tc.action, tc.valid)
		}
	}
}

func TestAutoTitleHistoryRefineShiftAndCap(t *testing.T) {
	dir := t.TempDir()
	storeFile := filepath.Join(dir, "session-titles.json")
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", storeFile)

	sid := "22222222-3333-4444-5555-666666666666"
	t0 := time.Unix(1_700_000_000, 0).UnixMilli()

	// 1. First task recorded.
	if err := saveAutoTitleEntryWithAction(sid, autoTitleEntry{
		Title: "修复头像图标裁剪与闪烁", Agent: "agy", UpdatedAt: t0, UserTurns: 2, Provider: "grok",
	}, autoTitleShift); err != nil {
		t.Fatal(err)
	}

	// 2. Explicit REFINE updates last entry in place without adding a duplicate row.
	t1 := t0 + int64(5*time.Minute/time.Millisecond)
	if err := saveAutoTitleEntryWithAction(sid, autoTitleEntry{
		Title: "修复 Agy 头像图标与加载闪烁", Agent: "agy", UpdatedAt: t1, UserTurns: 3, Provider: "grok",
	}, autoTitleRefine); err != nil {
		t.Fatal(err)
	}
	hist := resolveSessionTitleHistory(sid, "", "agy")
	if len(hist) != 1 || hist[0].Title != "修复 Agy 头像图标与加载闪烁" || hist[0].At != t0 || hist[0].UserTurns != 3 {
		t.Fatalf("after refine hist = %#v", hist)
	}

	// 3. Similarity guard: minor rewording even without REFINE prefix updates in place.
	t2 := t1 + int64(5*time.Minute/time.Millisecond)
	if err := saveAutoTitleEntryWithAction(sid, autoTitleEntry{
		Title: "修复 Agy 头像图标及加载闪烁", Agent: "agy", UpdatedAt: t2, UserTurns: 5, Provider: "grok",
	}, autoTitleShift); err != nil {
		t.Fatal(err)
	}
	hist = resolveSessionTitleHistory(sid, "", "agy")
	if len(hist) != 1 {
		t.Fatalf("similar rewording must refine in place, got %d entries: %#v", len(hist), hist)
	}

	// 4. Genuine new task appends a second entry and stamps ended_at on the previous one.
	t3 := t2 + int64(6*time.Minute/time.Millisecond)
	if err := saveAutoTitleEntryWithAction(sid, autoTitleEntry{
		Title: "新增后台自动标题与管理页面", Agent: "agy", UpdatedAt: t3, UserTurns: 8, Provider: "claude",
	}, autoTitleShift); err != nil {
		t.Fatal(err)
	}
	hist = resolveSessionTitleHistory(sid, "", "agy")
	if len(hist) != 2 {
		t.Fatalf("expected 2 tasks, got %d: %#v", len(hist), hist)
	}
	if hist[0].EndedAt != t3 || hist[1].Title != "新增后台自动标题与管理页面" || hist[1].EndedAt != 0 {
		t.Fatalf("unexpected task transition: %#v", hist)
	}

	// 5. UNCHANGED preserves existing history intact.
	t4 := t3 + int64(5*time.Minute/time.Millisecond)
	if err := saveAutoTitleEntryWithAction(sid, autoTitleEntry{
		Title: "新增后台自动标题与管理页面", Agent: "agy", UpdatedAt: t4, UserTurns: 9, Provider: "claude",
	}, autoTitleUnchanged); err != nil {
		t.Fatal(err)
	}
	if got := resolveSessionTitleHistory(sid, "", "agy"); len(got) != 2 {
		t.Fatalf("UNCHANGED must preserve 2 history items, got %d", len(got))
	}

	// 6. Manual /rename appends a manual task entry and locks the title.
	lockSessionTitle(sid, "agy", "手动固定任务名称")
	hist = resolveSessionTitleHistory(sid, "", "agy")
	if len(hist) != 3 || hist[2].Source != "manual" || hist[2].Title != "手动固定任务名称" {
		t.Fatalf("manual rename history = %#v", hist)
	}

	// 7. History caps at autoTitleMaxHistory (50).
	var big []autoTitleHistoryItem
	for i := 0; i < 60; i++ {
		big = appendTitleHistory(big, autoTitleHistoryItem{
			Title:     "独立任务模块-" + string(rune('A'+(i%26))) + "-" + string(rune('0'+(i/26))),
			At:        t0 + int64(i)*int64(10*time.Minute/time.Millisecond),
			UserTurns: i*3 + 1,
			Source:    "auto",
		}, autoTitleShift)
	}
	if len(big) != autoTitleMaxHistory {
		t.Fatalf("history len = %d, want cap %d", len(big), autoTitleMaxHistory)
	}
}

func TestShouldAutoTitleDebounceAndTriggers(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	baseCtx := autoTitleContext{promptText: "p", substantiveUsers: 1, digest: "d1"}
	running := attention.Entry{SessionID: "s1", Status: "running"}
	done := attention.Entry{SessionID: "s1", Status: "done"}

	// First turn fires even while running so new sessions get titled quickly.
	if trig, ok := shouldAutoTitle(running, autoTitleEntry{}, false, baseCtx, now); !ok || trig != "first_turn" {
		t.Fatalf("first turn = (%q, %v), want (first_turn, true)", trig, ok)
	}

	prev := autoTitleEntry{
		Title:      "修复图标裁剪",
		UpdatedAt:  now.Add(-30 * time.Second).UnixMilli(),
		UserTurns:  1,
		LastDigest: "d1",
	}
	// Identical digest never re-runs.
	if _, ok := shouldAutoTitle(done, prev, true, baseCtx, now); ok {
		t.Fatal("same digest must not re-run")
	}

	// Cooldown blocks re-run within 90s even with new turns.
	ctx3 := autoTitleContext{promptText: "p3", substantiveUsers: 3, digest: "d3"}
	if _, ok := shouldAutoTitle(done, prev, true, ctx3, now); ok {
		t.Fatal("cooldown must block re-run")
	}

	// After cooldown: running session waits for turn completion; done triggers topic_shift.
	prev.UpdatedAt = now.Add(-2 * time.Minute).UnixMilli()
	if _, ok := shouldAutoTitle(running, prev, true, ctx3, now); ok {
		t.Fatal("running session with existing title must wait for settle")
	}
	if trig, ok := shouldAutoTitle(done, prev, true, ctx3, now); !ok || trig != "topic_shift" {
		t.Fatalf("2+ new turns after cooldown = (%q, %v), want (topic_shift, true)", trig, ok)
	}

	// 1 new turn triggers only after TopicShiftAge (4m).
	ctx2 := autoTitleContext{promptText: "p2", substantiveUsers: 2, digest: "d2"}
	if _, ok := shouldAutoTitle(done, prev, true, ctx2, now); ok {
		t.Fatal("1 new turn before 4m must not re-run")
	}
	prev.UpdatedAt = now.Add(-5 * time.Minute).UnixMilli()
	if trig, ok := shouldAutoTitle(done, prev, true, ctx2, now); !ok || trig != "topic_shift" {
		t.Fatalf("1 new turn after 5m = (%q, %v), want (topic_shift, true)", trig, ok)
	}

	// Locked manual /rename never re-runs.
	prev.Locked = true
	if _, ok := shouldAutoTitle(done, prev, true, ctx3, now); ok {
		t.Fatal("locked entry must never auto-title")
	}
}

func TestAutoTitlePrecedenceAndStore(t *testing.T) {
	dir := t.TempDir()
	storeFile := filepath.Join(dir, "session-titles.json")
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", storeFile)

	// Claude transcript with ai-title (not manual) vs custom-title (manual).
	claudeAI := filepath.Join(dir, "claude-ai.jsonl")
	_ = os.WriteFile(claudeAI, []byte(`{"type":"ai-title","aiTitle":"旧 AI 标题"}`+"\n"), 0o600)

	claudeManual := filepath.Join(dir, "claude-manual.jsonl")
	_ = os.WriteFile(claudeManual, []byte(
		`{"type":"user","message":{"role":"user","content":"hello"}}`+"\n"+
			`{"type":"custom-title","customTitle":"人工重命名标题"}`+"\n",
	), 0o600)

	// Native fallback before auto-title exists.
	if got := resolveSessionTitle("sid-ai", claudeAI, "claude"); got != "旧 AI 标题" {
		t.Fatalf("fallback title = %q, want 旧 AI 标题", got)
	}

	// Auto-title overrides native ai-title...
	if err := saveAutoTitleEntry("sid-ai", autoTitleEntry{
		Title: "自动更新后的新标题", Agent: "claude", UpdatedAt: time.Now().UnixMilli(), UserTurns: 3,
	}); err != nil {
		t.Fatal(err)
	}
	if got := resolveSessionTitle("sid-ai", claudeAI, "claude"); got != "自动更新后的新标题" {
		t.Fatalf("auto title = %q, want 自动更新后的新标题", got)
	}

	// ...but Claude's manual custom-title always wins over auto-title.
	_ = saveAutoTitleEntry("sid-manual", autoTitleEntry{
		Title: "不应覆盖人工标题", Agent: "claude", UpdatedAt: time.Now().UnixMilli(), UserTurns: 3,
	})
	if got := resolveSessionTitle("sid-manual", claudeManual, "claude"); got != "人工重命名标题" {
		t.Fatalf("manual custom-title = %q, want 人工重命名标题", got)
	}

	// Web /rename lock wins and cannot be overwritten by a subsequent auto save.
	lockSessionTitle("sid-agy", "agy", "手动固定标题")
	_ = saveAutoTitleEntry("sid-agy", autoTitleEntry{
		Title: "后台试图覆盖", Agent: "agy", UpdatedAt: time.Now().UnixMilli(), UserTurns: 5,
	})
	if got := resolveSessionTitle("sid-agy", "", "agy"); got != "手动固定标题" {
		t.Fatalf("locked rename = %q, want 手动固定标题", got)
	}
}

func TestAutoTitlerSweepEndToEnd(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	storeFile := filepath.Join(home, ".local", "state", "wezdeck", "session-titles.json")
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", storeFile)

	// Write a minimal Agy transcript so findTranscript resolves it.
	convID := "11111111-2222-3333-4444-555555555555"
	agyLogDir := filepath.Join(home, ".gemini", "antigravity-cli", "brain", convID, ".system_generated", "logs")
	if err := os.MkdirAll(agyLogDir, 0o700); err != nil {
		t.Fatal(err)
	}
	agyPath := filepath.Join(agyLogDir, "transcript_full.jsonl")
	writeAgyRows := func(rows []map[string]any) {
		var lines []string
		for _, r := range rows {
			b, _ := json.Marshal(r)
			lines = append(lines, string(b))
		}
		if err := os.WriteFile(agyPath, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeAgyRows([]map[string]any{
		{"type": "USER_INPUT", "content": "<USER_REQUEST>\n加固本机 Runtime 和远程中转访问控制\n</USER_REQUEST>", "timestamp": "2026-11-27T01:00:00Z"},
		{"type": "PLANNER_RESPONSE", "content": "已完成安全加固并上线。", "timestamp": "2026-11-27T01:05:00Z"},
	})

	origRun := runAutoTitleFunc
	defer func() { runAutoTitleFunc = origRun }()

	calls := 0
	var lastPrompt string
	runAutoTitleFunc = func(_ context.Context, prompt string) (string, string, error) {
		calls++
		lastPrompt = prompt
		if calls == 1 {
			return "加固 Runtime 与中转访问控制", "grok", nil
		}
		if calls == 2 {
			return "UNCHANGED", "grok", nil
		}
		return "", "grok", errors.New("boom")
	}

	now := time.Unix(1_700_000_000, 0)
	titler := newAutoTitler()
	titler.now = func() time.Time { return now }

	entries := map[string]attention.Entry{
		convID: {SessionID: convID, AgentName: "agy", Status: "done", TS: now.UnixMilli()},
	}

	// Sweep 1: first_turn generates title.
	if n := titler.sweep(context.Background(), entries); n != 1 {
		t.Fatalf("sweep 1 processed = %d, want 1", n)
	}
	if got := resolveSessionTitle(convID, agyPath, "agy"); got != "加固 Runtime 与中转访问控制" {
		t.Fatalf("title after sweep 1 = %q", got)
	}
	if !strings.Contains(lastPrompt, "加固本机 Runtime") {
		t.Fatalf("prompt missing user context: %s", lastPrompt)
	}

	// Sweep 2 immediately: same digest, skipped.
	if n := titler.sweep(context.Background(), entries); n != 0 {
		t.Fatalf("sweep 2 processed = %d, want 0", n)
	}

	// Append 2 substantive turns + advance clock past cooldown → UNCHANGED keeps title.
	writeAgyRows([]map[string]any{
		{"type": "USER_INPUT", "content": "<USER_REQUEST>\n加固本机 Runtime 和远程中转访问控制\n</USER_REQUEST>", "timestamp": "2026-11-27T01:00:00Z"},
		{"type": "PLANNER_RESPONSE", "content": "已完成安全加固并上线。", "timestamp": "2026-11-27T01:05:00Z"},
		{"type": "USER_INPUT", "content": "<USER_REQUEST>\n可以\n</USER_REQUEST>", "timestamp": "2026-11-27T01:06:00Z"},
		{"type": "USER_INPUT", "content": "<USER_REQUEST>\n继续排查会话列表图标切换闪烁原因\n</USER_REQUEST>", "timestamp": "2026-11-27T01:10:00Z"},
		{"type": "USER_INPUT", "content": "<USER_REQUEST>\n再把交互卡等待提示抖动也一并修复\n</USER_REQUEST>", "timestamp": "2026-11-27T01:15:00Z"},
		{"type": "PLANNER_RESPONSE", "content": "已完成零布局位移改造。", "timestamp": "2026-11-27T01:16:00Z"},
	})
	now = now.Add(3 * time.Minute)
	if n := titler.sweep(context.Background(), entries); n != 1 {
		t.Fatalf("sweep 3 processed = %d, want 1", n)
	}
	if got := resolveSessionTitle(convID, agyPath, "agy"); got != "加固 Runtime 与中转访问控制" {
		t.Fatalf("UNCHANGED must keep title, got %q", got)
	}
	if calls != 2 {
		t.Fatalf("calls = %d, want 2", calls)
	}
}

func TestAutoTitleConfigStatusAndUnlock(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", filepath.Join(dir, "session-titles.json"))
	t.Setenv("WEZDECK_AUTOTITLE_CONFIG_FILE", filepath.Join(dir, "autotitle-config.json"))
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))

	// Configure enabled=false, provider=claude, interval=60
	res, err := updateAutoTitle(json.RawMessage(`{"op":"configure","enabled":false,"provider":"claude","interval_s":60}`))
	if err != nil {
		t.Fatalf("configure failed: %v", err)
	}
	m := res.(map[string]any)
	if m["enabled"] != false || m["provider"] != "claude" || m["interval_s"] != 60 {
		t.Fatalf("unexpected status after configure: %#v", m)
	}

	// Reject unknown provider
	if _, err := updateAutoTitle(json.RawMessage(`{"op":"configure","provider":"bogus"}`)); err == nil {
		t.Fatal("expected error for unsupported provider")
	}

	// Lock & unlock title + source reporting
	sid := "11111111-2222-3333-4444-555555555555"
	lockSessionTitle(sid, "agy", "人工固定标题")
	if src := resolveSessionTitleSource(sid, "", "agy"); src != "manual" {
		t.Fatalf("locked source = %q, want manual", src)
	}
	if _, err := updateAutoTitle(json.RawMessage(`{"op":"unlock","session_id":"` + sid + `"}`)); err != nil {
		t.Fatalf("unlock failed: %v", err)
	}
	if src := resolveSessionTitleSource(sid, "", "agy"); src != "auto" {
		t.Fatalf("unlocked source = %q, want auto", src)
	}
}

func TestAutoTitleProvidersSkipDisabledAndFindFnm(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", "/usr/bin:/bin")

	// Create fake executables: grok in ~/.local/bin, claude in ~/.local/bin, codex in fnm default bin.
	for _, rel := range []string{
		".local/bin/grok",
		".local/bin/claude",
		".local/share/fnm/aliases/default/bin/codex",
	} {
		p := filepath.Join(home, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}

	// Mark claude disabled in agent-profiles settings.
	cfgDir := filepath.Join(home, ".config", "wezdeck", "agent-profiles")
	if err := os.MkdirAll(cfgDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfgDir, "claude.json"), []byte(`{"disabled":true,"note":"当前不可用"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	providers := listAutoTitleProviders()
	byID := map[string]autoTitleProviderInfo{}
	for _, p := range providers {
		byID[p.ID] = p
	}
	if !byID["grok"].Available || byID["grok"].Disabled {
		t.Fatalf("grok should be available and enabled: %#v", byID["grok"])
	}
	if byID["claude"].Available || !byID["claude"].Disabled {
		t.Fatalf("claude should be unavailable and disabled: %#v", byID["claude"])
	}
	if !byID["codex"].Available || byID["codex"].Disabled {
		t.Fatalf("codex in fnm bin should be available: %#v", byID["codex"])
	}

	order := enabledAutoTitleOrder()
	if strings.Join(order, ",") != "grok,codex" {
		t.Fatalf("enabledAutoTitleOrder = %v, want [grok codex]", order)
	}
}
