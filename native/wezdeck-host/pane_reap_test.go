package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

// stubbornAgent: an "agent" that ignores SIGHUP (like agy) and holds one
// inotify instance. ignoreTerm makes it ignore SIGTERM too.
func stubbornAgent(t *testing.T, dir string, ignoreTerm bool) string {
	t.Helper()
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 missing")
	}
	term := ""
	if ignoreTerm {
		term = "signal.signal(signal.SIGTERM, signal.SIG_IGN); "
	}
	// named agy so the relay's agent checks see an agent binary
	python, _ := exec.LookPath("python3")
	if resolved, err := filepath.EvalSymlinks(python); err == nil {
		python = resolved
	}
	bin := filepath.Join(dir, "agent-bin")
	_ = os.MkdirAll(bin, 0o755)
	agy := filepath.Join(bin, "agy")
	if _, err := os.Lstat(agy); err != nil {
		if err := os.Symlink(python, agy); err != nil {
			t.Fatal(err)
		}
	}
	script := filepath.Join(dir, "stubborn-agent")
	body := fmt.Sprintf("#!/usr/bin/env bash\nexec "+agy+" -c 'import ctypes, signal, time; signal.signal(signal.SIGHUP, signal.SIG_IGN); %sfd = ctypes.CDLL(None).inotify_init(); assert fd >= 0; time.sleep(600)'\n", term)
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	return script
}

// productionLikeWrapper: like primary-pane-wrapper.sh, a bash that traps HUP
// but waits on the agent in the foreground, so the trap never runs.
func productionLikeWrapper(t *testing.T, dir string) string {
	t.Helper()
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0o700); err != nil {
		t.Fatal(err)
	}
	wrapper := filepath.Join(runtimeDir, "primary-pane-wrapper.sh")
	if err := os.WriteFile(wrapper, []byte("trap 'exit 129' HUP\n\"$@\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	return wrapper
}

func treeInotify(procs []paneProc) int {
	n := 0
	for _, p := range liveOf(procs) {
		n += paneTreeCost(p.PID).Inotify - childInotify(p.PID)
	}
	return n
}

// childInotify: paneTreeCost counts descendants too; subtract them so each
// process is counted once.
func childInotify(pid int) int {
	total := paneTreeCost(pid).Inotify
	own := 0
	if fds, err := os.ReadDir(filepath.Join("/proc", fmt.Sprint(pid), "fd")); err == nil {
		for _, fd := range fds {
			if target, err := os.Readlink(filepath.Join("/proc", fmt.Sprint(pid), "fd", fd.Name())); err == nil && target == "anon_inode:inotify" {
				own++
			}
		}
	}
	return total - own
}

func waitFor(t *testing.T, what string, limit time.Duration, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(limit)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestReapPaneTreeEscalatesToKill(t *testing.T) {
	if !paneReapSupported() {
		t.Skip("no /proc")
	}
	dir := t.TempDir()
	cmd := exec.Command(stubbornAgent(t, dir, true))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { _ = cmd.Wait() }()
	var snap []paneProc
	waitFor(t, "the agent's inotify instance", 3*time.Second, func() bool {
		snap = snapshotPaneTree(cmd.Process.Pid)
		return treeInotify(snap) == 1
	})
	res, err := reapPaneTree(snap, 300*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	if res.Termed != 1 || res.Killed != 1 || len(liveOf(snap)) != 0 {
		t.Fatalf("a TERM-ignoring agent needs SIGKILL: %#v", res)
	}
}

func TestSnapshotPaneTreeSkipsReusedPid(t *testing.T) {
	p := paneProc{PID: os.Getpid(), Start: 1}
	if p.alive() {
		t.Fatal("a different start time is another process")
	}
}

// The agy case: the agent ignores SIGHUP and the wrapper cannot run its
// trap, so respawn-pane -k alone leaves both on a deleted pty. Sleeping
// must end the whole tree before it counts as dormant.
func TestSleepSessionEndsHupIgnoringAgent(t *testing.T) {
	resetAutoDormant(t)
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(dir, "agent-profiles"))
	t.Setenv("WEZTERM_MANAGED_SHELL", "/bin/bash")
	t.Setenv("WEZDECK_REPO", dir)
	const id = "abababab-1111-2222-3333-444444444444"
	doc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"status":"idle","ts":%d,"agent_name":"claude"}}}`,
		id, id, socket, pane, time.Now().Add(-3*time.Hour).UnixMilli())
	if err := os.WriteFile(attention, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) string {
		t.Helper()
		out, err := tmux.Command(socket, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	wrapper := productionLikeWrapper(t, dir)
	run("respawn-pane", "-k", "-t", pane, fmt.Sprintf("bash %q %q", wrapper, stubbornAgent(t, dir, false)))
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	run("set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude")
	project := filepath.Join(dir, ".claude", "projects", "-work")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, id+".jsonl"), []byte(`{"type":"user","cwd":"/work","message":{"role":"user","content":"hi"}}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var before []paneProc
	waitFor(t, "the wrapped agent and its inotify instance", 5*time.Second, func() bool {
		pid := panePID(socket, pane)
		before = snapshotPaneTree(pid)
		_, _, ok := autoDormantPane(id)
		return ok && treeInotify(before) == 1
	})

	if err := sleepSession(id, "critical: inotify 124/128"); err != nil {
		t.Fatalf("sleep: %v", err)
	}
	if left := liveOf(before); len(left) != 0 {
		t.Fatalf("the old wrapper and agent must be gone, left %s", describeProcs(left))
	}
	if n := treeInotify(before); n != 0 {
		t.Fatalf("the agent's inotify instance must be released, still %d", n)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_dormant"); got != "1" {
		t.Fatalf("pane is dormant once the tree is gone, got %q", got)
	}
}

// Orphans an older relay left: wrapper + HUP-ignoring agent on a deleted
// pty whose pane is now dormant. The startup sweep logs them and, unless
// WEZDECK_ORPHAN_REAP=0, ends them.
func TestSweepDormantPaneOrphans(t *testing.T) {
	if !paneReapSupported() {
		t.Skip("no /proc")
	}
	for _, reap := range []bool{false, true} {
		t.Run(fmt.Sprintf("reap=%t", reap), func(t *testing.T) {
			dir, socket, pane, _ := restartFixture(t)
			if !reap {
				t.Setenv("WEZDECK_ORPHAN_REAP", "0")
			}
			run := func(args ...string) string {
				t.Helper()
				out, err := tmux.Command(socket, args...).CombinedOutput()
				if err != nil {
					t.Fatalf("tmux %v: %v: %s", args, err, out)
				}
				return strings.TrimSpace(string(out))
			}
			wrapper := productionLikeWrapper(t, dir)
			run("respawn-pane", "-k", "-t", pane, fmt.Sprintf("bash %q %q", wrapper, stubbornAgent(t, dir, false)))
			var tree []paneProc
			waitFor(t, "the agent", 5*time.Second, func() bool {
				tree = snapshotPaneTree(panePID(socket, pane))
				return treeInotify(tree) == 1
			})
			// what the relay did before this fix: mark dormant, respawn only
			run("set-option", "-p", "-t", pane, "@wezdeck_dormant", "1")
			run("respawn-pane", "-k", "-t", pane, "exec bash --noprofile --norc -i")
			time.Sleep(300 * time.Millisecond)
			if len(liveOf(tree)) == 0 {
				t.Skip("this tmux/kernel ended the HUP-ignoring tree on its own")
			}
			orphans := findDormantPaneOrphans(tmuxPaneDormantState)
			mine := 0
			for _, o := range orphans {
				if o.pane == pane && o.socket == socket {
					mine++
				}
			}
			if mine != 1 {
				t.Fatalf("the orphan group of this pane should be found once, got %d of %#v", mine, orphans)
			}
			sweepDormantPaneOrphans(context.Background())
			if reap {
				if left := liveOf(tree); len(left) != 0 {
					t.Fatalf("sweep must end the orphans, left %s", describeProcs(left))
				}
				return
			}
			if len(liveOf(tree)) == 0 {
				t.Fatal("WEZDECK_ORPHAN_REAP=0 only logs")
			}
			if _, err := reapPaneTree(tree, time.Second); err != nil {
				t.Fatal(err)
			}
		})
	}
}

// A pane that is not dormant is never an orphan target, even with a
// deleted pty under a wrapper.
func TestSweepIgnoresNonDormantPanes(t *testing.T) {
	if !paneReapSupported() {
		t.Skip("no /proc")
	}
	dir, socket, pane, _ := restartFixture(t)
	run := func(args ...string) {
		t.Helper()
		if out, err := tmux.Command(socket, args...).CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
	}
	wrapper := productionLikeWrapper(t, dir)
	run("respawn-pane", "-k", "-t", pane, fmt.Sprintf("bash %q %q", wrapper, stubbornAgent(t, dir, false)))
	var tree []paneProc
	waitFor(t, "the agent", 5*time.Second, func() bool {
		tree = snapshotPaneTree(panePID(socket, pane))
		return treeInotify(tree) == 1
	})
	t.Cleanup(func() { _, _ = reapPaneTree(tree, time.Second) })
	run("respawn-pane", "-k", "-t", pane, "exec bash --noprofile --norc -i")
	time.Sleep(300 * time.Millisecond)
	for _, o := range findDormantPaneOrphans(tmuxPaneDormantState) {
		if o.pane == pane && o.socket == socket {
			t.Fatalf("a non-dormant pane's leftovers are not swept: %#v", o)
		}
	}
}

// Web restart / upgrade restart replace a running agent through
// session-restart.sh; a HUP-ignoring old agent must not outlive it.
func TestRestartSessionEndsHupIgnoringOldAgent(t *testing.T) {
	dir, socket, pane, _ := restartFixture(t)
	run := func(args ...string) {
		t.Helper()
		if out, err := tmux.Command(socket, args...).CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
	}
	wrapper := productionLikeWrapper(t, dir)
	run("respawn-pane", "-k", "-t", pane, fmt.Sprintf("bash %q %q", wrapper, stubbornAgent(t, dir, false)))
	var tree []paneProc
	waitFor(t, "the agent", 5*time.Second, func() bool {
		tree = snapshotPaneTree(panePID(socket, pane))
		return treeInotify(tree) == 1 && paneHasAgentProcess(socket, pane)
	})
	stub := filepath.Join(dir, "restart-stub")
	_ = os.WriteFile(stub, []byte(fmt.Sprintf(`#!/usr/bin/env bash
tmux respawn-pane -k -t %q %q
echo outcome=respawned
`, pane, filepath.Join(dir, "pane-bin", "claude")+" 600")), 0o755)
	t.Setenv("WEZDECK_SESSION_RESTART_CMD", stub)
	if _, err := restartSession([]byte(`{"id":"s1"}`)); err != nil {
		t.Fatal(err)
	}
	if left := liveOf(tree); len(left) != 0 {
		t.Fatalf("the replaced agent must be gone, left %s", describeProcs(left))
	}
	if !paneHasAgentProcess(socket, pane) {
		t.Fatal("the new agent must keep running")
	}
}

// A script that resumed in place (pane_pid unchanged) is not a
// replacement: nothing is killed.
func TestPaneReplacementLeavesUnreplacedPane(t *testing.T) {
	_, socket, pane, _ := restartFixture(t)
	r := beforePaneReplace(socket, pane, "test", "s1")
	if len(r.snapshot) == 0 {
		t.Fatal("snapshot of the live pane")
	}
	if err := r.finish(); err != nil {
		t.Fatal(err)
	}
	if len(liveOf(r.snapshot)) != len(r.snapshot) {
		t.Fatal("an unreplaced pane keeps its processes")
	}
}
