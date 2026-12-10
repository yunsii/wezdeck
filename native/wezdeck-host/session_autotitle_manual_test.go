package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func TestStripSessionReferences(t *testing.T) {
	// the platform's 复制引用 block pasted inside a fence, the user's own words
	// typed straight after the tmux line (a real message, 2026-12-02)
	in := "```\n[wezdeck 会话] 起草给黄志华的上线反馈（claude）\nsession_id: b4a4192d-0846-4031-a382-7aab02f35d7a\n" +
		"transcript: ~/.claude/projects/x/b4a4192d.jsonl\ncwd: ~/work/.worktrees/a/session-c3（分支 hotfix/i18n-node-sqlite）\n" +
		"tmux: -S /tmp/tmux-1000/default -t %39（会话 worktree_task_x）刚才这个会话我第一次往上滚一下，突然又跑到底部了\n```\n另外再看看标题"
	got := stripSessionReferences(in)
	want := "（引用了另一个会话）\n刚才这个会话我第一次往上滚一下，突然又跑到底部了\n另外再看看标题"
	if got != want {
		t.Fatalf("got %q\nwant %q", got, want)
	}
	if strings.Contains(got, "黄志华") || strings.Contains(got, "session_id") {
		t.Fatalf("reference leaked: %q", got)
	}
	// a block on its own, ordinary text and code untouched
	if got := stripSessionReferences("[wezdeck 会话] 甲（codex）\nsession_id: 1\ncwd: /x"); got != sessionRefMarker {
		t.Fatalf("bare block = %q", got)
	}
	plain := "修复 cwd: 显示\nsession_id: 不在引用块里"
	if got := stripSessionReferences(plain); got != plain {
		t.Fatalf("plain text changed: %q", got)
	}
}

func writeClaudeTranscript(t *testing.T, home, id string, rows ...string) string {
	t.Helper()
	dir := filepath.Join(home, ".claude", "projects", "-p")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, id+".jsonl")
	if err := os.WriteFile(p, []byte(strings.Join(rows, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestManualTitleInheritedReleaseAndRename(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", filepath.Join(home, "titles.json"))
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	id := "20cb8097-54c4-4d4c-8209-adc678febe7a"
	custom := func(s string) string { return fmt.Sprintf(`{"type":"custom-title","customTitle":%q}`, s) }
	user := `{"type":"user","message":{"role":"user","content":"添加加班技能"}}`
	path := writeClaudeTranscript(t, home, id, custom("组织管理"), user, custom("组织管理"))

	// inherited across /clear: still the user's manual name
	if got := manualSessionTitle(id, path, "claude"); got != "组织管理" {
		t.Fatalf("inherited manual = %q", got)
	}
	if got := resolveSessionTitleSource(id, path, "claude"); got != "manual" {
		t.Fatalf("source = %q", got)
	}

	// 恢复自动标题: no stored entry yet, the transcript keeps the name
	if _, err := updateAutoTitle(json.RawMessage(`{"op":"unlock","session_id":"` + id + `"}`)); err != nil {
		t.Fatal(err)
	}
	if got := manualSessionTitle(id, path, "claude"); got != "" {
		t.Fatalf("released name still manual: %q", got)
	}
	if got := resolveSessionTitle(id, path, "claude"); got != "" {
		t.Fatalf("released name came back as the title: %q", got)
	}

	// an automatic title keeps the release
	if err := saveAutoTitleEntry(id, autoTitleEntry{Title: "添加加班技能", Agent: "claude", UpdatedAt: time.Now().UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	if got := resolveSessionTitle(id, path, "claude"); got != "添加加班技能" {
		t.Fatalf("auto title after release = %q", got)
	}
	if loadAutoTitles()[id].Released != "组织管理" {
		t.Fatalf("release lost on auto save: %+v", loadAutoTitles()[id])
	}

	// renaming again to another name is manual again
	writeClaudeTranscript(t, home, id, custom("组织管理"), user, custom("组织管理"), custom("加班登记"))
	if got := resolveSessionTitle(id, path, "claude"); got != "加班登记" {
		t.Fatalf("new rename = %q", got)
	}
}

func TestAutoTitleShiftNeedsTwoProposals(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_SESSION_TITLES_FILE", filepath.Join(dir, "titles.json"))
	id := "11111111-2222-3333-4444-555555555555"
	if err := saveAutoTitleEntry(id, autoTitleEntry{Title: "sqlite3 迁移到 Node 内置模块", Agent: "agy", UpdatedAt: 1, UserTurns: 1}); err != nil {
		t.Fatal(err)
	}
	orig := runAutoTitleFunc
	defer func() { runAutoTitleFunc = orig }()
	replies := []string{"核实生产已上线", "UNCHANGED", "UNCHANGED", "起草上线反馈", "更新 lark-cli 技能包"}
	runAutoTitleFunc = func(context.Context, string) (string, string, error) {
		r := replies[0]
		replies = replies[1:]
		return r, "grok", nil
	}
	clock := time.Date(2026, 12, 10, 10, 0, 0, 0, time.Local)
	titler := newAutoTitler()
	titler.now = func() time.Time { return clock }
	run := func(turns int, after time.Duration) autoTitleEntry {
		clock = clock.Add(after)
		prev := loadAutoTitles()[id]
		titler.runCandidate(context.Background(), autoTitleCandidate{
			id: id, agent: "agy", currentTitle: prev.Title, prev: prev, hasPrev: true, trigger: "topic_shift",
			ctx: autoTitleContext{substantiveUsers: turns, digest: fmt.Sprint("d", turns)},
		})
		return loadAutoTitles()[id]
	}
	if e := run(3, time.Minute); e.Title != "sqlite3 迁移到 Node 内置模块" || e.Pending != "核实生产已上线" {
		t.Fatalf("first shift proposal applied: %+v", e)
	}
	// one UNCHANGED inside the window keeps the proposal (it used to drop it,
	// so a drifting session never got two shifts in a row)
	if e := run(5, 5*time.Minute); e.Title != "sqlite3 迁移到 Node 内置模块" || e.Pending != "核实生产已上线" {
		t.Fatalf("UNCHANGED within the window must keep the pending shift: %+v", e)
	}
	// past the window it expires
	if e := run(7, autoTitlePendingWindow); e.Pending != "" {
		t.Fatalf("stale pending shift kept: %+v", e)
	}
	if e := run(9, time.Minute); e.Pending != "起草上线反馈" || e.Title != "sqlite3 迁移到 Node 内置模块" {
		t.Fatalf("second pending = %+v", e)
	}
	e := run(11, 10*time.Minute)
	if e.Title != "更新 lark-cli 技能包" || e.Pending != "" || e.PendingAt != 0 {
		t.Fatalf("confirmed shift not applied: %+v", e)
	}
	if n := len(e.History); n != 2 {
		t.Fatalf("history = %+v", e.History)
	}
}

func TestAutoTitleContextKeepsOpeningAndHidesReferences(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	id := "33333333-2222-3333-4444-555555555555"
	var rows []string
	add := func(role, text string) {
		b, _ := json.Marshal(map[string]any{"type": role, "message": map[string]any{"role": role, "content": text}})
		rows = append(rows, string(b))
	}
	add("user", "把 sqlite3 迁移到 Node 内置 node:sqlite 模块")
	for i := 0; i < 6; i++ {
		add("user", fmt.Sprintf("第 %d 步：核实 PFB 环境的实测结果", i+1))
		add("assistant", "好的")
	}
	add("user", "[wezdeck 会话] 起草给黄志华的上线反馈（claude）\nsession_id: b4a4\ntmux: -t %39 帮我看这个会话为什么滚动跳到底部")
	path := writeClaudeTranscript(t, home, id, rows...)
	hist := []autoTitleHistoryItem{{Title: "sqlite3 迁移到 Node 内置模块"}, {Title: "升级i18n后PFB实测"}}
	ctx := buildAutoTitleContext(attention.Entry{GitBranch: "hotfix/i18n-node-sqlite"}, path, "claude", "升级i18n后PFB实测", hist)
	p := ctx.promptText
	for _, want := range []string{"How the session started", "node:sqlite", "Earlier titles (oldest to newest): sqlite3 迁移到 Node 内置模块 → 升级i18n后PFB实测", sessionRefMarker, "帮我看这个会话为什么滚动跳到底部", "Branch: hotfix/i18n-node-sqlite"} {
		if !strings.Contains(p, want) {
			t.Errorf("prompt missing %q:\n%s", want, p)
		}
	}
	if strings.Contains(p, "黄志华") {
		t.Errorf("referenced session title leaked:\n%s", p)
	}
}
