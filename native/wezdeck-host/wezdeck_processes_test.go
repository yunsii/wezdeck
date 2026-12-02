package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fakeProc(t *testing.T, root string, pid int, argv []string, fds int, rssKiB int64) {
	t.Helper()
	dir := filepath.Join(root, fmt.Sprint(pid))
	if err := os.MkdirAll(filepath.Join(dir, "fd"), 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < fds; i++ {
		if err := os.WriteFile(filepath.Join(dir, "fd", fmt.Sprint(i)), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(dir, "cmdline"), []byte(strings.Join(argv, "\x00")+"\x00"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "status"), []byte(fmt.Sprintf("Name:\twezdeck-host\nVmRSS:\t  %d kB\nThreads:\t27\n", rssKiB)), 0o644)
}

func TestScanWezdeckProcessesReportsThisInstallsLongRunningRoles(t *testing.T) {
	root := t.TempDir()
	bin := "/home/u/wezdeck/native/wezdeck-host/bin"
	fakeProc(t, root, 10, []string{bin + "/wezdeck-host.b", "relay"}, 9, 55*1024)
	// the leak of 2026-12-03 (scaled down: 1000 open files is the warn line)
	fakeProc(t, root, 11, []string{bin + "/wezdeck-host", "local", "--listen", "127.0.0.1:35793"}, 1200, 44*1024)
	fakeProc(t, root, 12, []string{bin + "/wezdeck-host", "otel"}, 12, 30*1024)
	fakeProc(t, root, 13, []string{bin + "/wezdeck-host", "diag", "--wait"}, 5, 10*1024)      // a CLI call
	fakeProc(t, root, 14, []string{"/tmp/worktree/bin/wezdeck-host", "relay"}, 5000, 10*1024) // a test stack
	fakeProc(t, root, 15, []string{"/usr/bin/sleep", "relay"}, 1, 1)                          // not ours
	if err := os.MkdirAll(filepath.Join(root, "self"), 0o755); err != nil {                   // non-numeric entries
		t.Fatal(err)
	}

	got := scanWezdeckProcesses(root, bin, time.UnixMilli(1000))
	if got.SampledAt != 1000 || got.Level != "warn" {
		t.Fatalf("status %+v", got)
	}
	roles := map[string]wezdeckProcess{}
	for _, item := range got.Items {
		roles[item.Role] = item
	}
	if len(got.Items) != 3 || roles["relay"].PID != 10 || roles["otel"].PID != 12 {
		t.Fatalf("items %+v", got.Items)
	}
	local := roles["local"]
	if local.FDs != 1200 || local.RSSMiB != 44 || local.Threads != 27 || local.Level != "warn" {
		t.Fatalf("local %+v", local)
	}
	if roles["relay"].Level != "ok" {
		t.Fatalf("relay %+v", roles["relay"])
	}
	if worst, ok := worstWezdeckProcess(got); !ok || worst.Role != "local" {
		t.Fatalf("worst %+v", worst)
	}
}

func TestWezdeckProcessLevels(t *testing.T) {
	for _, tc := range []struct {
		fds  int
		rss  int64
		want string
	}{
		{60, 60, "ok"},
		{wezdeckWarnFDs, 60, "warn"},
		{60, wezdeckWarnRSSMiB, "warn"},
		{wezdeckCritFDs, 60, "crit"},
		{60, wezdeckCritRSSMiB, "crit"},
	} {
		if got := wezdeckProcessLevel(wezdeckProcess{FDs: tc.fds, RSSMiB: tc.rss}); got != tc.want {
			t.Errorf("fds=%d rss=%d: %s, want %s", tc.fds, tc.rss, got, tc.want)
		}
	}
}

// a crit level reaches the same push path as disk and memory
func TestWezdeckProcessCritPushes(t *testing.T) {
	t.Setenv("WEZDECK_RESOURCE_PUSH_STATE_FILE", filepath.Join(t.TempDir(), "push.json"))
	var sent []pushEmitFrame
	w := newResourcePushWatcher(func(frame pushEmitFrame) bool { sent = append(sent, frame); return true })
	now := time.Now()
	var data hostResourceStatus
	data.Processes = wezdeckProcessStatus{SampledAt: now.UnixMilli(), Level: "crit", Items: []wezdeckProcess{
		{Role: "local", FDs: 9030, RSSMiB: 374, Level: "crit"},
	}}
	w.observe(data, now)
	if len(sent) != 1 || sent[0].Tag != "resource:wezdeck-process" || !strings.Contains(sent[0].Body, "local 打开了 9030 个文件") {
		t.Fatalf("sent %+v", sent)
	}
}
