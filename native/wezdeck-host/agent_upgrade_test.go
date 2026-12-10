package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func TestAgentProgramOf(t *testing.T) {
	cases := []struct {
		family, exe string
		argv        []string
		want        string
	}{
		{"claude", "/h/.local/share/claude/versions/2.1.333", nil, "/h/.local/share/claude/versions/2.1.333"},
		{"claude", "/usr/bin/bash", nil, ""},
		{"codex", "/usr/bin/node", []string{"node", "/n/lib/node_modules/@openai/codex/bin/codex.js"}, "/n/lib/node_modules/@openai/codex/package.json"},
		{"grok", "/h/.grok/bin/grok.real (deleted)", nil, "/h/.grok/bin/grok.real"},
		{"grok", "/usr/bin/python3", []string{"python3", "/h/.grok/bin/grok-focus-filter.py"}, "/h/.grok/bin/grok-focus-filter.py"},
		{"agy", "/h/.local/bin/agy", nil, "/h/.local/bin/agy"},
	}
	for _, c := range cases {
		if got := agentProgramOf(c.family, c.exe, c.argv); got != c.want {
			t.Fatalf("%s %s: %q want %q", c.family, c.exe, got, c.want)
		}
	}
}

func TestUpgradeVerdict(t *testing.T) {
	start := time.Unix(1000, 0)
	exe := "/h/.local/share/claude/versions/2.1.332"
	p := agentProcess{Exe: exe, Program: exe, Started: start}
	if v := upgradeVerdict("claude", p, start.Add(-time.Hour), nil, exe); v != nil {
		t.Fatalf("current claude flagged: %+v", v)
	}
	v := upgradeVerdict("claude", p, start.Add(-time.Hour), nil, "/h/.local/share/claude/versions/2.1.333")
	if v == nil || v.Reason != "version" || v.Running != "2.1.332" || v.Installed != "2.1.333" {
		t.Fatalf("newer claude installed: %+v", v)
	}
	deleted := agentProcess{Exe: "/h/.grok/bin/grok.real (deleted)", Program: "/h/.grok/bin/grok.real", Started: start}
	if v := upgradeVerdict("grok", deleted, time.Time{}, errors.New("gone"), ""); v == nil || v.Reason != "deleted" {
		t.Fatalf("deleted exe: %+v", v)
	}
	agy := agentProcess{Exe: "/h/.local/bin/agy", Program: "/h/.local/bin/agy", Started: start}
	if v := upgradeVerdict("agy", agy, start.Add(time.Second), nil, ""); v != nil {
		t.Fatalf("within start slack: %+v", v)
	}
	if v := upgradeVerdict("agy", agy, start.Add(time.Minute), nil, ""); v == nil || v.Reason != "replaced" {
		t.Fatalf("rewritten in place: %+v", v)
	}
}

// A real process: a copy of sleep standing in for grok, then upgraded in
// place (mtime) and by reinstall (unlinked exe).
func TestFindAgentProcessDetectsUpgrade(t *testing.T) {
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Skip("no sleep")
	}
	dir := filepath.Join(t.TempDir(), ".grok", "bin")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "grok.real")
	copyFile := func() {
		t.Helper()
		src, err := os.Open(sleep)
		if err != nil {
			t.Fatal(err)
		}
		defer src.Close()
		dst, err := os.OpenFile(bin+".tmp", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(dst, src); err != nil {
			t.Fatal(err)
		}
		dst.Close()
		if err := os.Rename(bin+".tmp", bin); err != nil {
			t.Fatal(err)
		}
	}
	copyFile()
	cmd := exec.Command(bin, "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	time.Sleep(100 * time.Millisecond)
	p, ok := findAgentProcess(cmd.Process.Pid, "grok")
	if !ok || p.Program != bin || time.Since(p.Started) > time.Minute || time.Since(p.Started) < 0 {
		t.Fatalf("process %+v ok=%v", p, ok)
	}
	info, _ := os.Stat(bin)
	if v := upgradeVerdict("grok", p, info.ModTime(), nil, ""); v != nil {
		t.Fatalf("fresh process flagged: %+v", v)
	}
	future := time.Now().Add(time.Minute)
	if err := os.Chtimes(bin, future, future); err != nil {
		t.Fatal(err)
	}
	info, _ = os.Stat(bin)
	if v := upgradeVerdict("grok", p, info.ModTime(), nil, ""); v == nil || v.Reason != "replaced" {
		t.Fatalf("in-place upgrade: %+v", v)
	}
	copyFile() // reinstall: the running inode is unlinked
	p, ok = findAgentProcess(cmd.Process.Pid, "grok")
	if !ok {
		t.Fatal("process lost after reinstall")
	}
	info, _ = os.Stat(bin)
	if v := upgradeVerdict("grok", p, info.ModTime(), nil, ""); v == nil || v.Reason != "deleted" {
		t.Fatalf("reinstall: %+v (exe %s)", v, p.Exe)
	}
}

func idleUpgradeCard(id string, lastMin int, now time.Time) sessionCard {
	return sessionCard{ID: id, Agent: "claude", Status: "idle", TmuxPane: "%1", DeskIdleS: -1,
		OrderAt: now.Add(-time.Duration(lastMin) * time.Minute).UnixMilli(),
		Upgrade: &agentUpgrade{Running: "2.1.332", Installed: "2.1.333", Reason: "version"}}
}

func TestUpgradeIdleRules(t *testing.T) {
	now := time.Now()
	ok := idleUpgradeCard("a", 30, now)
	if !upgradeIdle(ok, now, nil) {
		t.Fatal("idle, behind, untouched for 30 min: should restart")
	}
	cases := map[string]func(c *sessionCard){
		"current":     func(c *sessionCard) { c.Upgrade = nil },
		"failed":      func(c *sessionCard) { c.Upgrade = &agentUpgrade{Reason: "version", Failed: "boom"} },
		"running":     func(c *sessionCard) { c.Status = "running" },
		"waiting":     func(c *sessionCard) { c.Status, c.WaitingKind = "waiting", "permission_prompt" },
		"background":  func(c *sessionCard) { c.Background = []attention.BgTask{{ID: "t"}} },
		"recent turn": func(c *sessionCard) { c.OrderAt = now.Add(-2 * time.Minute).UnixMilli() },
		"desk typing": func(c *sessionCard) { c.DeskIdleS = 60 },
		"starting":    func(c *sessionCard) { c.RestartPending = true },
		"no pane":     func(c *sessionCard) { c.TmuxPane = "" },
	}
	for name, change := range cases {
		c := idleUpgradeCard("a", 30, now)
		change(&c)
		if upgradeIdle(c, now, nil) {
			t.Fatalf("%s: should not restart", name)
		}
	}
	if upgradeIdle(ok, now, func(string) bool { return true }) {
		t.Fatal("unsent messages: should not restart")
	}
}

func resetUpgrader() {
	upgrader.Lock()
	upgrader.failedAt, upgrader.streak, upgrader.failed = time.Time{}, 0, map[string]string{}
	upgrader.Unlock()
}

func TestUpgradeOneIdleSessionPicksOldestAndSkipsAFailure(t *testing.T) {
	useTempOutbox(t)
	resetUpgrader()
	now := time.Now()
	cards := []sessionCard{idleUpgradeCard("newer", 20, now), idleUpgradeCard("older", 90, now), idleUpgradeCard("fresh", 1, now)}
	list := func() ([]sessionCard, error) { return cards, nil }
	var restarted []string
	ok := func(id string) (string, error) { restarted = append(restarted, id); return "auto/transcript", nil }
	fail := func(id string) (string, error) {
		restarted = append(restarted, id)
		return "", errors.New("the restarted agent stopped at its Bypass Permissions confirmation")
	}
	upgradeOneIdleSession(now, list, fail)
	if upgradeFailure("older") == "" {
		t.Fatal("failure not recorded")
	}
	// one stuck session does not stall the rest: the next tick moves on
	upgradeOneIdleSession(now.Add(time.Minute), list, ok)
	if len(restarted) != 2 || restarted[1] != "newer" {
		t.Fatalf("rollout should skip the failed session and continue: %v", restarted)
	}
	// and the failed one is not retried
	upgradeOneIdleSession(now.Add(2*time.Minute), list, ok)
	if len(restarted) != 3 || restarted[2] != "newer" {
		t.Fatalf("failed session retried: %v", restarted)
	}
}

func TestUpgradeRolloutHoldsAfterAFailureStreak(t *testing.T) {
	useTempOutbox(t)
	resetUpgrader()
	now := time.Now()
	var cards []sessionCard
	for i := range 5 {
		cards = append(cards, idleUpgradeCard(fmt.Sprintf("s%d", i), 90-i, now))
	}
	list := func() ([]sessionCard, error) { return cards, nil }
	var tried []string
	fail := func(id string) (string, error) { tried = append(tried, id); return "", errors.New("pane gone") }
	for i := range upgradeFailureStreak {
		upgradeOneIdleSession(now.Add(time.Duration(i)*time.Minute), list, fail)
	}
	if len(tried) != upgradeFailureStreak {
		t.Fatalf("tried %v", tried)
	}
	ok := func(id string) (string, error) { tried = append(tried, id); return "", nil }
	upgradeOneIdleSession(now.Add(10*time.Minute), list, ok)
	if len(tried) != upgradeFailureStreak {
		t.Fatalf("rollout did not hold after %d failures in a row: %v", upgradeFailureStreak, tried)
	}
	upgradeOneIdleSession(now.Add(2*time.Hour), list, ok)
	if len(tried) != upgradeFailureStreak+1 {
		t.Fatalf("rollout did not resume after the hold: %v", tried)
	}
}

func TestUpgradeFailureStreakResetsOnSuccess(t *testing.T) {
	useTempOutbox(t)
	resetUpgrader()
	now := time.Now()
	var cards []sessionCard
	for i := range 6 {
		cards = append(cards, idleUpgradeCard(fmt.Sprintf("s%d", i), 90-i, now))
	}
	list := func() ([]sessionCard, error) { return cards, nil }
	n := 0
	// fail, fail, ok, fail, fail: never three in a row
	pattern := []bool{false, false, true, false, false, true}
	step := func(id string) (string, error) {
		good := pattern[n]
		n++
		if good {
			return "", nil
		}
		return "", errors.New("boom")
	}
	for i := range pattern {
		upgradeOneIdleSession(now.Add(time.Duration(i)*time.Minute), list, step)
	}
	if n != len(pattern) {
		t.Fatalf("rollout held although failures never ran %d in a row: ran %d", upgradeFailureStreak, n)
	}
}

func TestPermissionOfMode(t *testing.T) {
	for mode, want := range map[string]string{
		"auto": "auto", "bypassPermissions": "full-access", "full-access": "full-access",
		"plan": "", "default": "", "acceptEdits": "", "": "",
	} {
		if got := permissionOfMode(mode); got != want {
			t.Errorf("%q: got %q want %q", mode, got, want)
		}
	}
}

// The 2026-12-03..11 case: the chat's first-seen record and the pane said
// full-access, every turn of the transcript said auto. Resume must use auto.
func TestUpgradeKeepPermissionPrefersTranscript(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	useTempSessionStore(t)
	const id = "0b9a3f2e-1111-4222-8333-944455556666"
	dir := filepath.Join(home, ".claude", "projects", "-wt")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	line := func(mode, ts string) string {
		return `{"type":"user","permissionMode":"` + mode + `","timestamp":"` + ts + `","message":{"role":"user","content":"hi"}}` + "\n"
	}
	path := filepath.Join(dir, id+".jsonl")
	if err := os.WriteFile(path, []byte(line("auto", "2026-12-01T10:05:47Z")+line("auto", "2026-12-01T12:40:10Z")), 0o644); err != nil {
		t.Fatal(err)
	}
	bindLiveChats([]chatObservation{{AgentID: id, Pane: paneA, Worktree: "/wt/a", Permission: "full-access"}})
	if p, src := upgradeKeepPermission(id); p != "auto" || src != "transcript" {
		t.Fatalf("got %q/%q, want auto/transcript", p, src)
	}
	// an explicit switch from the Web after the last turn wins
	if err := setChatPermission(id, "full-access"); err != nil {
		t.Fatal(err)
	}
	if p, src := upgradeKeepPermission(id); p != "full-access" || src != "switch" {
		t.Fatalf("got %q/%q, want full-access/switch", p, src)
	}
	// no transcript and no switch: leave it to the pane record
	if p, src := upgradeKeepPermission("0b9a3f2e-1111-4222-8333-000000000000"); p != "" || src != "pane" {
		t.Fatalf("got %q/%q, want pane fallback", p, src)
	}
}
