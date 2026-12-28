package main

// Agy's background tasks (run_command past its wait, schedule timers), from
// its transcript: a tool result with status RUNNING opens one, a [Message]
// from the task closes it. The Stop hook reads the same rows for the entry's
// running_kind (scripts/runtime/agent-attention/lib/agy_bg_tasks.py); here
// they also give the call, the start time and the log's last lines.

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

const agyStillRunning = "Background command is still running"

var (
	agyTaskStartRe   = regexp.MustCompile(`(?m)^Tool is running as a background task with task id: (?:\S+/)?(task-\d+)\s*$`)
	agyTaskTimerRe   = regexp.MustCompile(`(?m)^Task Description: Timer: ((?:\d+[hms] ?)+)`)
	agyTaskMessageRe = regexp.MustCompile(`(?m)^\[Message\] .*?\bsender=(?:\S+/)?(task-\d+) .*?content=(.*)$`)
	agyTaskIDRe      = regexp.MustCompile(`^task-\d+$`)
)

// trackAgyTask: the call at idx went to the background.
func (t *transcript) trackAgyTask(idx int, content, ts string) {
	m := agyTaskStartRe.FindStringSubmatch(content)
	ms := parseTranscriptTimeMS(ts)
	if m == nil || ms <= 0 {
		return
	}
	run := taskRun{started: time.UnixMilli(ms)}
	if timer := agyTaskTimerRe.FindStringSubmatch(content); timer != nil {
		// a timer cancelled by its condition leaves no message
		if d, err := time.ParseDuration(strings.ReplaceAll(timer[1], " ", "")); err == nil {
			run.timer, run.expires = true, run.started.Add(d)
		}
	}
	if t.tasks == nil {
		t.tasks = map[string]int{}
	}
	if t.runs == nil {
		t.runs = map[string]taskRun{}
	}
	t.tasks[m[1]], t.runs[m[1]] = idx, run
}

// endAgyTasks: every message from a task ends it, except the periodic
// "still running" notice.
func (t *transcript) endAgyTasks(content string) {
	for _, m := range agyTaskMessageRe.FindAllStringSubmatch(content, -1) {
		if !strings.HasPrefix(m[2], agyStillRunning) {
			t.endTask(m[1])
		}
	}
}

// sessionBackground: the background tasks to show, and how many of them are
// the hook's own (dropExited keeps those). Callers hold transcriptsMu.
func sessionBackground(e attention.Entry, agent string, t *transcript, live bool, panePID int) ([]attention.BgTask, int) {
	bg := backgroundOf(e)
	fromHook := len(bg)
	if len(t.runs) == 0 && agent != "agy" || !live {
		return bg, fromHook
	}
	active := e.Status == "running" || e.Status == "waiting"
	switch agent {
	case "claude":
		// after the turn the hook's list says which shells still run
		midTurn := active && e.RunningKind != "background"
		proc, _ := findAgentProcess(panePID, agent)
		bg = withLiveTasks(bg, t.liveTasks(midTurn, proc.Started, time.Now()))
	case "agy":
		// the transcript is the newer word: the hook's list is from the Stop
		if !active {
			return nil, 0
		}
		if proc, ok := findAgentProcess(panePID, agent); ok {
			bg = t.liveTasks(true, proc.Started, time.Now())
			fromHook = len(bg)
		}
	}
	return bg, fromHook
}

// agyTaskLog: the file agy writes a task's output to.
func agyTaskLog(sessionID, taskID string) string {
	home, err := os.UserHomeDir()
	if err != nil || !agyTaskIDRe.MatchString(taskID) {
		return ""
	}
	path := filepath.Join(home, ".gemini", "antigravity-cli", "brain", sessionID,
		".system_generated", "tasks", taskID+".log")
	if !bgFileExists(path) {
		return ""
	}
	return path
}
