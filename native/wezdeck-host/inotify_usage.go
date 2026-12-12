package main

// inotify instances per user (host.resources `inotify`). The kernel caps
// them by fs.inotify.max_user_instances (128 by default), not by open files:
// on 2026-12-12 boot-restored agent panes held 120 of 128 (agy opens one
// instance per watched file, 7 each) and a new `next dev` failed with
// "Too many open files" while `ulimit -n` was 1048576. Grouping by program
// names the consumer instead of leaving a bare count.

import (
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type inotifyGroup struct {
	Command   string `json:"comm"`
	Processes int    `json:"processes"`
	Instances int    `json:"instances"`
}

type inotifyUsage struct {
	SampledAt int64          `json:"sampled_at"`
	Level     string         `json:"level"`
	Used      int            `json:"used"`
	Limit     int            `json:"limit"`
	WarnPct   float64        `json:"warn_pct"`
	CritPct   float64        `json:"crit_pct"`
	Top       []inotifyGroup `json:"top"`
}

const (
	inotifyWarnPct  = 80
	inotifyCritPct  = 95
	inotifyTopLimit = 5
	inotifyCacheTTL = 20 * time.Second
)

var (
	inotifyCacheMu sync.Mutex
	inotifyCache   inotifyUsage
)

// readInotifyUsage walks every /proc/*/fd, so a resources poll reuses a
// sample for inotifyCacheTTL.
func readInotifyUsage() inotifyUsage {
	inotifyCacheMu.Lock()
	defer inotifyCacheMu.Unlock()
	now := time.Now()
	if inotifyCache.SampledAt > 0 && now.Sub(time.UnixMilli(inotifyCache.SampledAt)) < inotifyCacheTTL {
		return inotifyCache
	}
	inotifyCache = scanInotifyUsage("/proc", os.Getuid(), now)
	return inotifyCache
}

// invalidateInotifyCache: auto dormancy re-measures after each sleep.
func invalidateInotifyCache() {
	inotifyCacheMu.Lock()
	inotifyCache = inotifyUsage{}
	inotifyCacheMu.Unlock()
}

func scanInotifyUsage(procRoot string, uid int, now time.Time) inotifyUsage {
	usage := inotifyUsage{SampledAt: now.UnixMilli(), Level: "ok", WarnPct: inotifyWarnPct, CritPct: inotifyCritPct, Top: []inotifyGroup{}}
	if raw, err := os.ReadFile(filepath.Join(procRoot, "sys", "fs", "inotify", "max_user_instances")); err == nil {
		usage.Limit, _ = strconv.Atoi(strings.TrimSpace(string(raw)))
	}
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return usage
	}
	groups := map[string]*inotifyGroup{}
	for _, entry := range entries {
		if _, err := strconv.Atoi(entry.Name()); err != nil {
			continue
		}
		dir := filepath.Join(procRoot, entry.Name())
		// the limit is per user: another user's watchers do not count
		if info, err := os.Stat(dir); err != nil {
			continue
		} else if st, ok := info.Sys().(*syscall.Stat_t); ok && int(st.Uid) != uid {
			continue
		}
		fds, err := os.ReadDir(filepath.Join(dir, "fd"))
		if err != nil {
			continue
		}
		count := 0
		for _, fd := range fds {
			if target, err := os.Readlink(filepath.Join(dir, "fd", fd.Name())); err == nil && target == "anon_inode:inotify" {
				count++
			}
		}
		if count == 0 {
			continue
		}
		comm := "?"
		if raw, err := os.ReadFile(filepath.Join(dir, "comm")); err == nil {
			comm = strings.TrimSpace(string(raw))
		}
		g := groups[comm]
		if g == nil {
			g = &inotifyGroup{Command: comm}
			groups[comm] = g
		}
		g.Processes++
		g.Instances += count
		usage.Used += count
	}
	for _, g := range groups {
		usage.Top = append(usage.Top, *g)
	}
	sort.Slice(usage.Top, func(i, j int) bool {
		if usage.Top[i].Instances != usage.Top[j].Instances {
			return usage.Top[i].Instances > usage.Top[j].Instances
		}
		return usage.Top[i].Command < usage.Top[j].Command
	})
	if len(usage.Top) > inotifyTopLimit {
		usage.Top = usage.Top[:inotifyTopLimit]
	}
	usage.Level = inotifyLevel(usage.Used, usage.Limit)
	return usage
}

func inotifyLevel(used, limit int) string {
	if limit <= 0 {
		return "ok"
	}
	pct := float64(used) * 100 / float64(limit)
	switch {
	case pct >= inotifyCritPct:
		return "crit"
	case pct >= inotifyWarnPct:
		return "warn"
	}
	return "ok"
}
