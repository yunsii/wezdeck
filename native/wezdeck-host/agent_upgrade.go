package main

// Agent upgrade detection (docs/session-identity.md, phase 2): a pane's agent
// process is behind when the program it runs was replaced after it started —
// the same test the host applies to itself (upgrade.go replaced). No version
// parsing is needed for that verdict, so every family works the same way and
// the relay's own PATH does not matter; Claude and Codex also report version
// strings for logs and the Web tag.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// agentUpgrade: a card's agent runs an older program than the one installed.
type agentUpgrade struct {
	Running   string `json:"running,omitempty"`
	Installed string `json:"installed,omitempty"`
	Reason    string `json:"reason"` // deleted | replaced | version | otel (agent_otel_missing.go)
	Failed    string `json:"failed,omitempty"`
}

// agentProcess: the agent program a pane runs and when it started.
type agentProcess struct {
	PID     int
	Exe     string // /proc/<pid>/exe, possibly ending in " (deleted)"
	Program string // the file whose replacement means an upgrade
	Started time.Time
}

// agentProgramOf picks, for a process, the file that identifies its agent
// program, or "" when the process is not that family's agent.
func agentProgramOf(family, exe string, argv []string) string {
	clean := strings.TrimSuffix(exe, " (deleted)")
	switch family {
	case "claude":
		if strings.Contains(clean, "/claude/versions/") {
			return clean
		}
	case "codex":
		for _, arg := range argv {
			if i := strings.Index(arg, "/@openai/codex/"); i >= 0 {
				return arg[:i] + "/@openai/codex/package.json"
			}
		}
		if filepath.Base(clean) == "codex" {
			return clean
		}
	case "grok":
		if strings.Contains(clean, "/.grok/") {
			return clean
		}
		for _, arg := range argv {
			if strings.Contains(arg, "/.grok/bin/") {
				return arg
			}
		}
	case "agy":
		if filepath.Base(clean) == "agy" {
			return clean
		}
	}
	return ""
}

// procUptime reads /proc/uptime (seconds since boot, on the clock that
// /proc/<pid>/stat start times use).
func procUptime() (time.Duration, bool) {
	raw, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0, false
	}
	fields := strings.Fields(string(raw))
	if len(fields) == 0 {
		return 0, false
	}
	sec, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return 0, false
	}
	return time.Duration(sec * float64(time.Second)), true
}

// processStart reads /proc/<pid>/stat field 22 (start, in clock ticks since
// boot; USER_HZ is 100 on Linux) and dates it as now minus the process's age.
// A boot time cached at relay start goes stale when the wall clock jumps
// (WSL after the host sleeps): fresh processes then dated minutes too early,
// looked older than their program file, and were restarted every minute.
func processStart(pid int) (time.Time, bool) {
	raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return time.Time{}, false
	}
	uptime, ok := procUptime()
	if !ok {
		return time.Time{}, false
	}
	s := string(raw)
	end := strings.LastIndexByte(s, ')')
	if end < 0 {
		return time.Time{}, false
	}
	fields := strings.Fields(s[end+1:])
	// fields[0] is field 3 (state); starttime is field 22
	if len(fields) < 20 {
		return time.Time{}, false
	}
	ticks, err := strconv.ParseInt(fields[19], 10, 64)
	if err != nil {
		return time.Time{}, false
	}
	age := uptime - time.Duration(ticks)*10*time.Millisecond
	if age < 0 {
		age = 0
	}
	return time.Now().Add(-age), true
}

// findAgentProcess walks the pane's process tree for the family's agent.
func findAgentProcess(root int, family string) (agentProcess, bool) {
	if root <= 0 || family == "" {
		return agentProcess{}, false
	}
	pids := []int{root}
	for i := 0; i < len(pids) && i < 64; i++ {
		pid := pids[i]
		exe, _ := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
		var argv []string
		if raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid)); err == nil {
			for _, part := range strings.Split(string(raw), "\x00") {
				if part != "" {
					argv = append(argv, part)
				}
			}
		}
		if program := agentProgramOf(family, exe, argv); program != "" {
			started, ok := processStart(pid)
			if !ok {
				return agentProcess{}, false
			}
			return agentProcess{PID: pid, Exe: exe, Program: program, Started: started}, true
		}
		children, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%d/children", pid, pid))
		if err != nil {
			continue
		}
		for _, child := range strings.Fields(string(children)) {
			if next, err := strconv.Atoi(child); err == nil && next > 0 {
				pids = append(pids, next)
			}
		}
	}
	return agentProcess{}, false
}

// claudeInstalled: the version directory ~/.local/bin/claude points at.
func claudeInstalled() string {
	if path := os.Getenv("WEZDECK_CLAUDE_BIN"); path != "" {
		target, _ := filepath.EvalSymlinks(path)
		return target
	}
	home, _ := os.UserHomeDir()
	target, _ := filepath.EvalSymlinks(filepath.Join(home, ".local", "bin", "claude"))
	return target
}

func packageVersion(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var pkg struct {
		Version string `json:"version"`
	}
	_ = json.Unmarshal(raw, &pkg)
	return pkg.Version
}

// upgradeVerdict decides from what was read; split out so it can be tested
// without real processes.
func upgradeVerdict(family string, p agentProcess, programModTime time.Time, programErr error, installed string) *agentUpgrade {
	running, current := "", ""
	switch family {
	case "claude":
		running = filepath.Base(strings.TrimSuffix(p.Exe, " (deleted)"))
		if installed != "" {
			current = filepath.Base(installed)
		}
	case "codex":
		current = packageVersion(p.Program)
	}
	switch {
	case strings.HasSuffix(p.Exe, " (deleted)"):
		return &agentUpgrade{Running: running, Installed: current, Reason: "deleted"}
	case family == "claude" && installed != "" && installed != strings.TrimSuffix(p.Exe, " (deleted)"):
		return &agentUpgrade{Running: running, Installed: current, Reason: "version"}
	case programErr == nil && programModTime.After(p.Started.Add(2*time.Second)):
		return &agentUpgrade{Running: running, Installed: current, Reason: "replaced"}
	}
	return nil
}

var upgradeCache = struct {
	sync.Mutex
	at     map[string]time.Time
	result map[string]*agentUpgrade
	logged map[string]string
}{at: map[string]time.Time{}, result: map[string]*agentUpgrade{}, logged: map[string]string{}}

// paneAgentUpgrade checks a pane's agent at most every 30 s.
func paneAgentUpgrade(sessionID string, pid int, family string) *agentUpgrade {
	key := fmt.Sprintf("%d|%s", pid, family)
	c := &upgradeCache
	c.Lock()
	if at, ok := c.at[key]; ok && time.Since(at) < 30*time.Second {
		res := c.result[key]
		c.Unlock()
		return res
	}
	c.Unlock()
	var res *agentUpgrade
	if p, ok := findAgentProcess(pid, family); ok {
		info, err := os.Stat(p.Program)
		var mod time.Time
		if err == nil {
			mod = info.ModTime()
		}
		installed := ""
		if family == "claude" {
			installed = claudeInstalled()
		}
		res = upgradeVerdict(family, p, mod, err, installed)
		if res == nil {
			res = paneOTelMissing(sessionID, family, p)
		}
	}
	c.Lock()
	c.at[key], c.result[key] = time.Now(), res
	sig := ""
	if res != nil {
		sig = res.Reason + "|" + res.Installed
	}
	prev, seen := c.logged[sessionID]
	if len(c.logged) > 512 {
		clear(c.logged)
	}
	c.logged[sessionID] = sig
	c.Unlock()
	if res != nil && (!seen || prev != sig) {
		hostlog.Logf("agent_upgrade", "outcome=detected session=%s family=%s reason=%s running=%s installed=%s",
			sessionID, family, res.Reason, res.Running, res.Installed)
	}
	return res
}
