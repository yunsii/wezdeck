package main

// Old agent processes must leave with their pane. respawn-pane -k only
// sends SIGHUP; agy ignores it, and primary-pane-wrapper.sh cannot run its
// HUP trap while it waits on the agent in the foreground. On 2026-12-12
// auto dormancy left six wrapper+agy pairs alive on deleted ptys, still
// holding 63 inotify instances. So every relay path that replaces an
// agent snapshots the pane's process tree first and, once the pane runs
// its new command, terminates what is left of the old tree: SIGTERM, a
// grace period, SIGKILL, then a re-check. Only that pane's processes are
// touched — the pane_pid's descendants and its session (survivors are
// reparented to init but keep the session id) — never a name match.

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/proc"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

const (
	paneReapGrace = 3 * time.Second
	paneReapKill  = time.Second
)

type paneProc struct {
	PID   int
	Start uint64 // starttime from /proc/<pid>/stat: guards against pid reuse
	Comm  string
}

type procStat struct {
	comm  string
	state byte
	ppid  int
	sid   int
	start uint64
}

var procRoot = "/proc"

func readProcStat(pid int) (procStat, bool) {
	raw, err := os.ReadFile(filepath.Join(procRoot, strconv.Itoa(pid), "stat"))
	if err != nil {
		return procStat{}, false
	}
	s := string(raw)
	open, closing := strings.IndexByte(s, '('), strings.LastIndexByte(s, ')')
	if open < 0 || closing < open {
		return procStat{}, false
	}
	f := strings.Fields(s[closing+1:])
	// state ppid pgrp session tty_nr tpgid flags minflt cminflt majflt
	// cmajflt utime stime cutime cstime priority nice num_threads
	// itrealvalue starttime
	if len(f) < 20 {
		return procStat{}, false
	}
	st := procStat{comm: s[open+1 : closing], state: f[0][0]}
	st.ppid, _ = strconv.Atoi(f[1])
	st.sid, _ = strconv.Atoi(f[3])
	st.start, _ = strconv.ParseUint(f[19], 10, 64)
	return st, true
}

// paneReapSupported: the snapshot needs /proc (Linux, WSL).
func paneReapSupported() bool {
	_, err := os.Stat(filepath.Join(procRoot, "self", "stat"))
	return err == nil
}

// snapshotPaneTree: the pane's processes — descendants of its pane_pid and
// every process in the session that pane_pid leads.
func snapshotPaneTree(panePID int) []paneProc {
	if panePID <= 0 || !paneReapSupported() {
		return nil
	}
	seen := map[int]bool{}
	var out []paneProc
	add := func(pid int) {
		if seen[pid] || pid == os.Getpid() {
			return
		}
		if st, ok := readProcStat(pid); ok && st.state != 'Z' && st.state != 'X' {
			seen[pid] = true
			out = append(out, paneProc{PID: pid, Start: st.start, Comm: st.comm})
		}
	}
	proc.Descendants(panePID, 512, func(pid int) bool { add(pid); return false })
	for _, pid := range sessionMembers(panePID) {
		add(pid)
	}
	return out
}

func sessionMembers(sid int) []int {
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return nil
	}
	var pids []int
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		if st, ok := readProcStat(pid); ok && st.sid == sid {
			pids = append(pids, pid)
		}
	}
	return pids
}

func (p paneProc) alive() bool {
	st, ok := readProcStat(p.PID)
	return ok && st.start == p.Start && st.state != 'Z' && st.state != 'X'
}

func liveOf(procs []paneProc) []paneProc {
	var left []paneProc
	for _, p := range procs {
		if p.alive() {
			left = append(left, p)
		}
	}
	return left
}

func describeProcs(procs []paneProc) string {
	parts := make([]string, 0, len(procs))
	for _, p := range procs {
		parts = append(parts, fmt.Sprintf("%s(%d)", p.Comm, p.PID))
	}
	return strings.Join(parts, ",")
}

type paneReapResult struct {
	Snapshot int    // processes the pane had before the replacement
	Termed   int    // still alive after the replacement: sent SIGTERM
	Killed   int    // still alive after the grace period: sent SIGKILL
	Left     string // still alive at the end (failure)
}

// reapPaneTree ends what is left of a snapshot: SIGTERM, wait grace,
// SIGKILL, wait, re-check. An error names the survivors.
func reapPaneTree(snapshot []paneProc, grace time.Duration) (paneReapResult, error) {
	res := paneReapResult{Snapshot: len(snapshot)}
	left := liveOf(snapshot)
	if len(left) == 0 {
		return res, nil
	}
	signal := func(procs []paneProc, sig syscall.Signal) {
		for _, p := range procs {
			if p.alive() { // re-check right before: the pid may have been reused
				_ = syscall.Kill(p.PID, sig)
			}
		}
	}
	waitGone := func(procs []paneProc, limit time.Duration) []paneProc {
		deadline := time.Now().Add(limit)
		for {
			procs = liveOf(procs)
			if len(procs) == 0 || time.Now().After(deadline) {
				return procs
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	res.Termed = len(left)
	signal(left, syscall.SIGTERM)
	left = waitGone(left, grace)
	if len(left) > 0 {
		res.Killed = len(left)
		signal(left, syscall.SIGKILL)
		left = waitGone(left, paneReapKill)
	}
	if len(left) > 0 {
		res.Left = describeProcs(left)
		return res, fmt.Errorf("old agent processes did not exit: %s", res.Left)
	}
	return res, nil
}

func panePID(socket, pane string) int {
	out, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{pane_id}\t#{pane_pid}").Output()
	if err != nil {
		return 0
	}
	id, pid, ok := strings.Cut(strings.TrimSpace(string(out)), "\t")
	if !ok || id != pane {
		return 0
	}
	n, _ := strconv.Atoi(pid)
	return n
}

// paneReplacement: snapshot before a path that replaces the pane's agent;
// finish after it, logging under category pane_reap.
type paneReplacement struct {
	socket, pane, via, session string
	oldPID                     int
	snapshot                   []paneProc
}

func beforePaneReplace(socket, pane, via, session string) paneReplacement {
	r := paneReplacement{socket: socket, pane: pane, via: via, session: session, oldPID: panePID(socket, pane)}
	r.snapshot = snapshotPaneTree(r.oldPID)
	return r
}

// finish reaps the old tree once the pane runs a new process. A pane whose
// pid did not change was not replaced (a script that resumed in place), so
// nothing is touched.
func (r paneReplacement) finish() error {
	if len(r.snapshot) == 0 {
		return nil
	}
	if now := panePID(r.socket, r.pane); now == r.oldPID {
		hostlog.Logf("pane_reap", "via=%s session=%s pane=%s outcome=not_replaced pid=%d", r.via, r.session, r.pane, r.oldPID)
		return nil
	}
	started := time.Now()
	res, err := reapPaneTree(r.snapshot, paneReapGrace)
	outcome := "clean"
	switch {
	case err != nil:
		outcome = "failed"
	case res.Killed > 0:
		outcome = "killed"
	case res.Termed > 0:
		outcome = "terminated"
	}
	hostlog.Logf("pane_reap", "via=%s session=%s pane=%s outcome=%s old_pid=%d snapshot=%d termed=%d killed=%d left=%q ms=%d",
		r.via, r.session, r.pane, outcome, r.oldPID, res.Snapshot, res.Termed, res.Killed, res.Left, time.Since(started).Milliseconds())
	return err
}

// orphanReapEnabled: the startup sweep ends orphans unless
// WEZDECK_ORPHAN_REAP=0 (then it only logs them).
func orphanReapEnabled() bool { return os.Getenv("WEZDECK_ORPHAN_REAP") != "0" }

type paneOrphan struct {
	sid          int
	socket, pane string
	procs        []paneProc
}

// findDormantPaneOrphans: process sessions left behind by a pane that is
// now dormant. Every condition must hold: a primary-pane-wrapper.sh leads
// the group, its terminal is a deleted pty, its TMUX / TMUX_PANE name a
// pane marked @wezdeck_dormant=1, and that pane now runs another session.
func findDormantPaneOrphans(paneState func(socket, pane string) (pid int, dormant bool, ok bool)) []paneOrphan {
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return nil
	}
	uid := os.Getuid()
	bySid := map[int]*paneOrphan{}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		dir := filepath.Join(procRoot, e.Name())
		if info, err := os.Stat(dir); err != nil {
			continue
		} else if st, ok := info.Sys().(*syscall.Stat_t); !ok || int(st.Uid) != uid {
			continue
		}
		cmdline, err := os.ReadFile(filepath.Join(dir, "cmdline"))
		if err != nil || !strings.Contains(string(cmdline), "primary-pane-wrapper.sh") {
			continue
		}
		if tty, err := os.Readlink(filepath.Join(dir, "fd", "0")); err != nil ||
			!strings.HasPrefix(tty, "/dev/pts/") || !strings.HasSuffix(tty, "(deleted)") {
			continue
		}
		st, ok := readProcStat(pid)
		if !ok || bySid[st.sid] != nil {
			continue
		}
		environ, err := os.ReadFile(filepath.Join(dir, "environ"))
		if err != nil {
			continue
		}
		var socket, pane string
		for _, kv := range strings.Split(string(environ), "\x00") {
			if v, ok := strings.CutPrefix(kv, "TMUX="); ok {
				socket, _, _ = strings.Cut(v, ",")
			} else if v, ok := strings.CutPrefix(kv, "TMUX_PANE="); ok {
				pane = v
			}
		}
		if socket == "" || pane == "" {
			continue
		}
		nowPID, dormant, ok := paneState(socket, pane)
		if !ok || !dormant || nowPID == st.sid {
			continue
		}
		var procs []paneProc
		for _, member := range sessionMembers(st.sid) {
			if mst, ok := readProcStat(member); ok && mst.state != 'Z' {
				procs = append(procs, paneProc{PID: member, Start: mst.start, Comm: mst.comm})
			}
		}
		bySid[st.sid] = &paneOrphan{sid: st.sid, socket: socket, pane: pane, procs: procs}
	}
	out := make([]paneOrphan, 0, len(bySid))
	for _, o := range bySid {
		out = append(out, *o)
	}
	return out
}

func tmuxPaneDormantState(socket, pane string) (int, bool, bool) {
	out, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{pane_id}\t#{pane_pid}\t#{@wezdeck_dormant}").Output()
	if err != nil {
		return 0, false, false
	}
	parts := strings.Split(strings.TrimSpace(string(out)), "\t")
	if len(parts) < 3 || parts[0] != pane {
		return 0, false, false
	}
	pid, _ := strconv.Atoi(parts[1])
	return pid, parts[2] == "1", true
}

// sweepDormantPaneOrphans runs once when the relay becomes active: orphans
// a relay before this fix left behind are logged and, unless disabled,
// ended the same way as a replacement.
func sweepDormantPaneOrphans(ctx context.Context) int {
	if !paneReapSupported() {
		return 0
	}
	reaped := 0
	for _, o := range findDormantPaneOrphans(tmuxPaneDormantState) {
		if ctx.Err() != nil {
			break
		}
		desc := describeProcs(o.procs)
		if !orphanReapEnabled() {
			hostlog.Logf("pane_reap", "via=orphan_sweep pane=%s sid=%d outcome=logged procs=%q", o.pane, o.sid, desc)
			continue
		}
		res, err := reapPaneTree(o.procs, paneReapGrace)
		outcome := "reaped"
		if err != nil {
			outcome = "failed"
		} else {
			reaped++
		}
		hostlog.Logf("pane_reap", "via=orphan_sweep pane=%s sid=%d outcome=%s procs=%q termed=%d killed=%d left=%q err=%q",
			o.pane, o.sid, outcome, desc, res.Termed, res.Killed, res.Left, hostlog.ErrText(err))
	}
	return reaped
}
