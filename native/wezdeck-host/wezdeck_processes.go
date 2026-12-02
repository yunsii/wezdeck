package main

// WezDeck's own long-running processes (relay, local entry, otel collector)
// in host.resources: open files, resident memory, threads, and a level. The
// local entry leaked a control-socket connection per page poll for weeks —
// ~9000 sockets and ~700 MB across two processes — with nothing on any page,
// log or badge (2026-12-03). Level changes now go through the same path as
// disk and memory: a resource_alert row, the page banner, a push on crit.

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type wezdeckProcess struct {
	Role    string `json:"role"`
	PID     int    `json:"pid"`
	FDs     int    `json:"fds"`
	RSSMiB  int64  `json:"rss_mib"`
	Threads int    `json:"threads"`
	Level   string `json:"level"`
}

type wezdeckProcessStatus struct {
	SampledAt  int64            `json:"sampled_at"`
	Level      string           `json:"level"`
	WarnFDs    int              `json:"warn_fds"`
	CritFDs    int              `json:"crit_fds"`
	WarnRSSMiB int64            `json:"warn_rss_mib"`
	CritRSSMiB int64            `json:"crit_rss_mib"`
	Items      []wezdeckProcess `json:"items"`
}

// Healthy: 10–60 open files and 40–60 MiB each (2026-12-03, a day's use).
const (
	wezdeckWarnFDs    = 1000
	wezdeckCritFDs    = 4000
	wezdeckWarnRSSMiB = 512
	wezdeckCritRSSMiB = 1024
)

// long-running roles only: CLI calls (diag, send …) come and go
var wezdeckProcessRoles = map[string]bool{"relay": true, "local": true, "otel": true}

func readWezdeckProcesses() wezdeckProcessStatus {
	exe, _ := os.Executable()
	return scanWezdeckProcesses("/proc", filepath.Dir(strings.TrimSuffix(exe, " (deleted)")), time.Now())
}

// scanWezdeckProcesses: processes started from binDir (this install's
// wezdeck-host, any A/B slot); a worktree's test stack is its own family.
func scanWezdeckProcesses(procRoot, binDir string, now time.Time) wezdeckProcessStatus {
	status := wezdeckProcessStatus{
		SampledAt: now.UnixMilli(), Level: "ok", Items: []wezdeckProcess{},
		WarnFDs: wezdeckWarnFDs, CritFDs: wezdeckCritFDs,
		WarnRSSMiB: wezdeckWarnRSSMiB, CritRSSMiB: wezdeckCritRSSMiB,
	}
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return status
	}
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		dir := filepath.Join(procRoot, entry.Name())
		raw, err := os.ReadFile(filepath.Join(dir, "cmdline"))
		if err != nil {
			continue
		}
		argv := strings.Split(strings.TrimRight(string(raw), "\x00"), "\x00")
		if len(argv) < 2 || filepath.Dir(argv[0]) != binDir ||
			!strings.HasPrefix(filepath.Base(argv[0]), "wezdeck-host") || !wezdeckProcessRoles[argv[1]] {
			continue
		}
		item := wezdeckProcess{Role: argv[1], PID: pid}
		if fds, err := os.ReadDir(filepath.Join(dir, "fd")); err == nil {
			item.FDs = len(fds)
		}
		if raw, err := os.ReadFile(filepath.Join(dir, "status")); err == nil {
			for _, line := range strings.Split(string(raw), "\n") {
				key, value, ok := strings.Cut(line, ":")
				if !ok {
					continue
				}
				fields := strings.Fields(value)
				if len(fields) == 0 {
					continue
				}
				n, _ := strconv.ParseInt(fields[0], 10, 64)
				switch key {
				case "VmRSS":
					item.RSSMiB = n / 1024
				case "Threads":
					item.Threads = int(n)
				}
			}
		}
		item.Level = wezdeckProcessLevel(item)
		if levelRank(item.Level) > levelRank(status.Level) {
			status.Level = item.Level
		}
		status.Items = append(status.Items, item)
	}
	return status
}

func wezdeckProcessLevel(item wezdeckProcess) string {
	switch {
	case item.FDs >= wezdeckCritFDs || item.RSSMiB >= wezdeckCritRSSMiB:
		return "crit"
	case item.FDs >= wezdeckWarnFDs || item.RSSMiB >= wezdeckWarnRSSMiB:
		return "warn"
	}
	return "ok"
}

func levelRank(level string) int {
	switch level {
	case "crit":
		return 2
	case "warn":
		return 1
	}
	return 0
}

// worstWezdeckProcess: the item behind the status level (push body)
func worstWezdeckProcess(status wezdeckProcessStatus) (wezdeckProcess, bool) {
	var worst wezdeckProcess
	found := false
	for _, item := range status.Items {
		if !found || levelRank(item.Level) > levelRank(worst.Level) ||
			(levelRank(item.Level) == levelRank(worst.Level) && item.FDs > worst.FDs) {
			worst, found = item, true
		}
	}
	return worst, found
}
