package main

// Live background tasks, read from the transcript, for what the attention
// hook's list lacks. Monitors: the hook registers shells only, and its scan
// calls a Monitor finished since Claude itself writes the output and no
// process holds it — the terminal said `1 monitor` while the web listed
// nothing (2026-12-16). Shells: the hook lists them only once the turn is
// over, so mid-turn they come from here. The status stays the hook's: a turn
// that ends with a Monitor still up is 完成 and notifies as such.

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

// taskRun: when a task started and when Claude ends it on its own (zero: a
// shell, or a Monitor whose start line named no expiry).
type taskRun struct {
	monitor          bool
	timer            bool // agy's schedule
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
	taskExitedPattern     = regexp.MustCompile(`^\[(?:exited with code .*|killed)\]$`)
	taskStoppedPattern    = regexp.MustCompile(`^(?:\{"message":")?Successfully stopped task: ([A-Za-z0-9_-]+)`)
)

func (t *transcript) trackRun(id, out, ts string, monitor bool) {
	run := taskRun{monitor: monitor}
	if ms := parseTranscriptTimeMS(ts); ms > 0 {
		run.started = time.UnixMilli(ms)
		if m := monitorExpiresPattern.FindStringSubmatch(strings.TrimSpace(out)); m != nil {
			if d, err := time.ParseDuration(m[1]); err == nil {
				run.expires = run.started.Add(d)
			}
		}
	}
	if t.runs == nil {
		t.runs = map[string]taskRun{}
	}
	t.runs[id] = run
}

// endTask: the task is over; its call is settled.
func (t *transcript) endTask(id string) {
	if idx, ok := t.tasks[id]; ok && idx < len(t.messages) {
		t.messages[idx].Pending = false
	}
	delete(t.tasks, id)
	delete(t.runs, id)
}

// liveTasks: the Monitors (and shells, when asked) still running, oldest
// first. The agent exiting leaves no line in the transcript: the expiry and
// the agent's start time (zero: unknown) bound those. Callers hold
// transcriptsMu when t is shared.
func (t *transcript) liveTasks(shells bool, agentStarted, now time.Time) []attention.BgTask {
	var ids []string
	for id, run := range t.runs {
		if _, ok := t.tasks[id]; !ok || run.started.IsZero() || (!run.monitor && !shells) {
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
		kind := "shell"
		if t.runs[id].monitor {
			kind = "monitor"
		} else if t.runs[id].timer {
			kind = "timer"
		}
		out = append(out, attention.BgTask{ID: id, Type: kind})
	}
	return out
}

// dropExited removes tasks whose output already ends in Claude's exit marker:
// a notification queued mid-turn reaches the transcript minutes later. The
// first `keep` are the hook's own: its status counts them, so they stay
// until it reconciles.
func dropExited(tasks []bgDetail, keep int) []bgDetail {
	out := tasks[:0]
	for i, task := range tasks {
		if n := len(task.Tail); i >= keep && n > 0 && taskExitedPattern.MatchString(task.Tail[n-1]) {
			continue
		}
		out = append(out, task)
	}
	return out
}

// withLiveTasks adds the live tasks the hook's list does not have.
func withLiveTasks(tasks, live []attention.BgTask) []attention.BgTask {
	seen := map[string]bool{}
	for _, task := range tasks {
		seen[task.ID] = true
	}
	for _, task := range live {
		if !seen[task.ID] {
			tasks = append(tasks, task)
		}
	}
	return tasks
}

var tasksLogged = struct {
	sync.Mutex
	n map[string][2]int
}{n: map[string][2]int{}}

// logLiveTasks: one row when a session's live task counts change.
func logLiveTasks(id string, tasks []bgDetail) {
	var n [2]int // monitors, shells
	for _, task := range tasks {
		if task.Type == "monitor" {
			n[0]++
		} else {
			n[1]++
		}
	}
	tasksLogged.Lock()
	prev := tasksLogged.n[id]
	if n == [2]int{} {
		delete(tasksLogged.n, id)
	} else {
		tasksLogged.n[id] = n
	}
	tasksLogged.Unlock()
	if prev != n {
		hostlog.Logf("session_background", "id=%s monitors=%d shells=%d prev_monitors=%d prev_shells=%d", id, n[0], n[1], prev[0], prev[1])
	}
}

// listMonitors: the live Monitors of a listed session. The list shows it still
// running once its turn is read, and auto dormancy and the upgrade restart
// leave it alone (both skip a card with background tasks).
func listMonitors(path string, panePID int) []attention.BgTask {
	info, err := os.Stat(path)
	if err != nil || time.Since(info.ModTime()) > monitorMaxAge {
		return nil
	}
	t, err := loadTranscript(path, "claude")
	if err != nil {
		return nil
	}
	transcriptsMu.Lock()
	defer transcriptsMu.Unlock()
	if len(t.runs) == 0 {
		return nil
	}
	proc, _ := findAgentProcess(panePID, "claude")
	return t.liveTasks(false, proc.Started, time.Now())
}
