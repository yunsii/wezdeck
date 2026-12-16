package main

// Live Monitors, read from the transcript. The attention hook registers
// background shells only: a Monitor's output file is written by Claude itself,
// so no process holds it and the hook's scan calls it finished — the terminal
// said `1 monitor` while the web listed nothing (2026-12-16). The relay adds
// them to `background` itself and leaves the status alone: a turn that ends
// with a Monitor still up is 完成 and notifies as such.

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// monitorRun: when a Monitor started and when Claude ends it on its own
// (zero: the start line named no expiry).
type monitorRun struct {
	started, expires time.Time
}

const (
	// the expiry notice lands a little after the deadline
	monitorExpiryGrace = 30 * time.Second
	// a transcript quiet for longer holds no live Monitor (they expire within
	// the hour), so the idle checks need not parse it
	monitorMaxAge = 65 * time.Minute
)

var (
	monitorExpiresPattern = regexp.MustCompile(`^Monitor started \(task [A-Za-z0-9_-]+, expires in ([0-9hms]+)`)
	taskStoppedPattern    = regexp.MustCompile(`^(?:\{"message":")?Successfully stopped task: ([A-Za-z0-9_-]+)`)
)

func (t *transcript) trackMonitor(id, out, ts string) {
	run := monitorRun{}
	if ms := parseTranscriptTimeMS(ts); ms > 0 {
		run.started = time.UnixMilli(ms)
		if m := monitorExpiresPattern.FindStringSubmatch(strings.TrimSpace(out)); m != nil {
			if d, err := time.ParseDuration(m[1]); err == nil {
				run.expires = run.started.Add(d)
			}
		}
	}
	if t.monitors == nil {
		t.monitors = map[string]monitorRun{}
	}
	t.monitors[id] = run
}

// endTask: the task is over; its call is settled.
func (t *transcript) endTask(id string) {
	if idx, ok := t.tasks[id]; ok && idx < len(t.messages) {
		t.messages[idx].Pending = false
	}
	delete(t.tasks, id)
	delete(t.monitors, id)
}

// liveMonitors: the Monitors still running, oldest first. Stopping one in the
// TUI, or the agent exiting, leaves no line in the transcript: the expiry and
// the agent's start time (zero: unknown) bound those. Callers hold
// transcriptsMu when t is shared.
func (t *transcript) liveMonitors(agentStarted, now time.Time) []attention.BgTask {
	var ids []string
	for id, run := range t.monitors {
		if _, ok := t.tasks[id]; !ok || run.started.IsZero() {
			continue
		}
		if !agentStarted.IsZero() && run.started.Before(agentStarted) {
			continue
		}
		if run.expires.IsZero() {
			if agentStarted.IsZero() {
				continue // nothing bounds it
			}
		} else if now.After(run.expires.Add(monitorExpiryGrace)) {
			continue
		}
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return t.tasks[ids[i]] < t.tasks[ids[j]] })
	out := make([]attention.BgTask, 0, len(ids))
	for _, id := range ids {
		out = append(out, attention.BgTask{ID: id, Type: "monitor"})
	}
	return out
}

// withMonitors adds the live Monitors the hook's list does not have.
func withMonitors(tasks, monitors []attention.BgTask) []attention.BgTask {
	seen := map[string]bool{}
	for _, task := range tasks {
		seen[task.ID] = true
	}
	for _, m := range monitors {
		if !seen[m.ID] {
			tasks = append(tasks, m)
		}
	}
	return tasks
}

var monitorsLogged = struct {
	sync.Mutex
	n map[string]int
}{n: map[string]int{}}

// logMonitors: one row when a session's live Monitor count changes.
func logMonitors(id string, n int) {
	monitorsLogged.Lock()
	prev := monitorsLogged.n[id]
	if n == 0 {
		delete(monitorsLogged.n, id)
	} else {
		monitorsLogged.n[id] = n
	}
	monitorsLogged.Unlock()
	if prev != n {
		hostlog.Logf("session_monitors", "id=%s live=%d prev=%d", id, n, prev)
	}
}

// sessionHasLiveMonitor: restarting or sleeping the session would kill a
// Monitor someone waits on.
func sessionHasLiveMonitor(id string) bool {
	path, agent := findTranscript(id)
	if path == "" || agent != "claude" {
		return false
	}
	info, err := os.Stat(path)
	if err != nil || time.Since(info.ModTime()) > monitorMaxAge {
		return false
	}
	t, err := loadTranscript(path, agent)
	if err != nil {
		return false
	}
	transcriptsMu.Lock()
	defer transcriptsMu.Unlock()
	return len(t.liveMonitors(time.Time{}, time.Now())) > 0
}

// sessionHeld: unsent messages or a live Monitor.
func sessionHeld(id string) bool {
	return sessionHasPendingWork(id) || sessionHasLiveMonitor(id)
}
