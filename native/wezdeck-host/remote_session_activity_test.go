package main

import (
	"strings"
	"testing"
)

func TestActivityOfTakesTheNewestStepOfTheTurn(t *testing.T) {
	msgs := []chatMessage{
		{Role: "user", Text: "修一下列表"},
		{Role: "assistant", Text: "## 先看代码\n\n我先读 **session-list**"},
		{Role: "tool", Tool: "Bash", Text: "Bash pnpm test", Pending: true},
	}
	got := activityOf(msgs)
	if got == nil || got.Role != "tool" || got.Text != "Bash pnpm test" || got.Tool != "Bash" || !got.Pending {
		t.Fatalf("tool step: %+v", got)
	}
	got = activityOf(msgs[:2])
	if got == nil || got.Role != "assistant" || got.Text != "先看代码" {
		t.Fatalf("assistant step: %+v", got)
	}
	// a fresh prompt with no step yet: nothing (the row shows the prompt)
	if got := activityOf(append(msgs, chatMessage{Role: "user", Text: "继续"})); got != nil {
		t.Fatalf("new turn: %+v", got)
	}
	// an empty assistant chunk is skipped for the step before it
	got = activityOf(append(msgs[:2], chatMessage{Role: "assistant", Text: "  \n"}))
	if got == nil || got.Text != "先看代码" {
		t.Fatalf("skip empty: %+v", got)
	}
}

func TestActivityDropsALeadingCdFromACommand(t *testing.T) {
	msgs := []chatMessage{
		{Role: "user", Text: "跑测试"},
		{Role: "tool", Tool: "Bash", Kind: toolKindCommand, Text: "Bash cd /home/me/repo/web && pnpm -s test"},
	}
	if got := activityOf(msgs); got == nil || got.Text != "Bash pnpm -s test" {
		t.Fatalf("cd: %+v", got)
	}
	// a cd alone, or a word that only starts with cd, stays as written
	if got := withoutLeadingCd("Bash cd /tmp", "Bash"); got != "Bash cd /tmp" {
		t.Fatalf("cd alone: %q", got)
	}
	if got := withoutLeadingCd("Bash cdk deploy && echo ok", "Bash"); got != "Bash cdk deploy && echo ok" {
		t.Fatalf("not a cd: %q", got)
	}
}

func TestActivityLineIsOneClippedLine(t *testing.T) {
	long := strings.Repeat("长", activityMaxRunes+20)
	if got := activityLine("\n- " + long + "\nsecond"); got != strings.Repeat("长", activityMaxRunes)+"…" {
		t.Fatalf("clip: %q", got)
	}
	if got := activityLine("> `pnpm` **ok**"); got != "pnpm ok" {
		t.Fatalf("marks: %q", got)
	}
}

func TestActivityPathsReadFromTheWorktree(t *testing.T) {
	root, home := "/home/me/github/.worktrees/repo/session-1", "/home/me"
	cases := map[string]string{
		"Edit " + root + "/scripts/runtime/jump.sh":      "Edit scripts/runtime/jump.sh",
		"Bash cat " + root + "/a.txt " + root + "/b.txt": "Bash cat a.txt b.txt",
		"Read /home/me/work/other/x.go":                  "Read ~/work/other/x.go",
		"Read /etc/hosts":                                "Read /etc/hosts",
		// a root that is a prefix of a sibling stays put
		"Read " + root + "0/x": "Read ~/github/.worktrees/repo/session-10/x",
	}
	for in, want := range cases {
		if got := shortenPaths(in, root, home); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
	// a session at home does not strip every path down to nothing
	if got := shortenPaths("Read /home/me/x", home, home); got != "Read ~/x" {
		t.Errorf("root at home: %q", got)
	}
}

func TestActivityLineSkipsALabel(t *testing.T) {
	if got := activityLine("结果：\n\n列表三个视图都通过了"); got != "列表三个视图都通过了" {
		t.Fatalf("label: %q", got)
	}
	if got := activityLine("**Summary:**\n- fixed the tab"); got != "fixed the tab" {
		t.Fatalf("english label: %q", got)
	}
	// a label alone still says something
	if got := activityLine("结果："); got != "结果：" {
		t.Fatalf("label alone: %q", got)
	}
	// a long sentence ending in a colon is the news itself
	long := "我先把三个视图的计数和跳转都核对一遍，然后再看下面这些失败用例："
	if got := activityLine(long + "\n- a"); got != long {
		t.Fatalf("long colon line: %q", got)
	}
}
