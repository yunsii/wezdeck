package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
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
