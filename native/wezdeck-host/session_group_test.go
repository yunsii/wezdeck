package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/proc"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func TestDeleteOrphanedSessionKeepsTranscript(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_STATE_HOME", filepath.Join(dir, "state"))
	state := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	repo, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", repo)
	transcripts := filepath.Join(dir, ".codex", "sessions", "2026", "11", "27")
	if err := os.MkdirAll(transcripts, 0700); err != nil {
		t.Fatal(err)
	}
	transcript := filepath.Join(transcripts, "rollout-2026-11-27T19-09-54-s1.jsonl")
	content := fmt.Sprintf("{\"type\":\"session_meta\",\"payload\":{\"cwd\":%q}}\n", filepath.Join(dir, "removed-checkout"))
	if err := os.WriteFile(transcript, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	doc := fmt.Sprintf(`{"version":1,"rev":1,"entries":{"s1":{"session_id":"s1","status":"running","ts":1234,"agent_name":"codex","tmux_socket":"/tmp/missing-tmux-socket","tmux_pane":"%%1"},"s2":{"session_id":"s2","status":"running","ts":1234,"agent_name":"codex","tmux_socket":%q,"tmux_pane":"%%2"}},"recent":[]}`, state)
	if err := os.WriteFile(state, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	before, err := listSessionsFor(true)
	if err != nil || len(before.(map[string]any)["sessions"].([]sessionCard)) != 0 {
		t.Fatalf("old orphan must not occupy the current session list: %v, %v", before, err)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archive_only" {
		t.Fatalf("orphan delete: %v, %v", result, err)
	}
	if !sessionWasClosed("s1") {
		t.Fatal("orphaned session was not closed")
	}
	active, _, err := attention.Read()
	if err != nil || active["s1"].SessionID != "" {
		t.Fatalf("orphaned attPath entry was not cleared: %v, %v", active["s1"], err)
	}
	after, err := listSessionsFor(true)
	if err != nil || len(after.(map[string]any)["sessions"].([]sessionCard)) != 0 {
		t.Fatalf("closed orphan must disappear from session list: %v, %v", after, err)
	}
	if _, err := sessionDetailFor(json.RawMessage(`{"id":"s1"}`), true); err == nil {
		t.Fatal("closed orphan detail is still readable")
	}
	if _, err := os.Stat(transcript); err != nil {
		t.Fatalf("delete removed transcript: %v", err)
	}
	if _, err := deleteGroupedSession(json.RawMessage(`{"id":"s2","confirm":true}`)); err == nil || sessionWasClosed("s2") {
		t.Fatal("an existing but unavailable socket must not be treated as an orphan")
	}
}

func TestStaleSessionNameCannotReuseAnotherPane(t *testing.T) {
	_, socket, pane, attPath := restartFixture(t)
	entry := attention.Entry{SessionID: "s1", TmuxSocket: socket, TmuxSession: "test-fixture-gone", TmuxPane: pane, AgentName: "claude"}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{"s1": entry}})
	if err := os.WriteFile(attPath, doc, 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, _, alive := paneState(entry); alive {
		t.Fatal("a pane in another tmux session was accepted")
	}
	listed, err := listSessionsFor(false)
	if err != nil {
		t.Fatal(err)
	}
	if cards := listed.(map[string]any)["sessions"].([]sessionCard); len(cards) != 0 {
		t.Fatalf("stale fixture escaped into the Web session list: %+v", cards)
	}
}

func TestStaleRecentCannotShadowRealPaneSession(t *testing.T) {
	_, socket, pane, _ := restartFixture(t)
	stale := attention.Recent{Entry: attention.Entry{
		SessionID: "fixture", TmuxSocket: socket, TmuxSession: "gone", TmuxPane: pane, AgentName: "claude",
	}, ArchivedTS: 2}
	real := attention.Recent{Entry: attention.Entry{
		SessionID: "real", TmuxSocket: socket, TmuxSession: "work", TmuxPane: pane, AgentName: "claude",
	}, ArchivedTS: 1}
	entries, _, _ := liveSessionsWithContext(nil, []attention.Recent{stale, real})
	if _, ok := entries["fixture"]; ok {
		t.Fatal("stale recent entry reused a pane in another session")
	}
	if _, ok := entries["real"]; !ok {
		t.Fatal("stale recent entry shadowed the real session")
	}
}

func TestDeleteSessionAfterAgentExitsToShell(t *testing.T) {
	dir, socket, pane, attPath := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_AGENT_SESSION_PINS_PATH", filepath.Join(dir, "pins.json"))
	repo, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", repo)
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", dir,
		"bash --noprofile --norc -i").CombinedOutput(); err != nil {
		t.Fatalf("respawn shell: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "set-option", "-p", "-t", pane,
		"@wezterm_agent_session_id", "s1").CombinedOutput(); err != nil {
		t.Fatalf("set stale pin: %v: %s", err, out)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		_, _, command, _, _, alive := paneState(attention.Entry{TmuxSocket: socket, TmuxPane: pane})
		if alive && command == "bash" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("pane did not settle on a shell")
		}
		time.Sleep(20 * time.Millisecond)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archive_only" {
		t.Fatalf("delete exited agent: %v, %v", result, err)
	}
	if !sessionWasClosed("s1") {
		t.Fatal("exited agent record was not closed")
	}
	if out, err := tmux.Command(socket, "display-message", "-p", "-t", pane,
		"#{pane_current_command}|#{@wezterm_agent_session_id}").Output(); err != nil || strings.TrimSpace(string(out)) != "bash|" {
		t.Fatalf("shell must survive without the old pin: %v, %q", err, out)
	}
	active, _, err := attention.Read()
	if err != nil || active["s1"].SessionID != "" {
		t.Fatalf("exited agent attPath remains in %s: %v, %v", attPath, active["s1"], err)
	}
}

func TestDeleteOldSessionAfterPaneStartsAnotherAgent(t *testing.T) {
	dir, socket, pane, _ := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, "config"))
	repo, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", repo)
	if out, err := tmux.Command(socket, "set-option", "-p", "-t", pane,
		"@wezterm_agent_session_id", "new-session").CombinedOutput(); err != nil {
		t.Fatalf("set new conversation pin: %v: %s", err, out)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archive_only" {
		t.Fatalf("delete old session: %v, %v", result, err)
	}
	if !sessionWasClosed("s1") {
		t.Fatal("old session was not closed")
	}
	if out, err := tmux.Command(socket, "display-message", "-p", "-t", pane,
		"#{pane_current_command}|#{@wezterm_agent_session_id}").Output(); err != nil || strings.TrimSpace(string(out)) != "claude|new-session" {
		t.Fatalf("new agent must keep its pane and pin: %v, %q", err, out)
	}
	active, _, err := attention.Read()
	if err != nil || active["s1"].SessionID != "" {
		t.Fatalf("old attPath entry remains: %v, %v", active["s1"], err)
	}
}

func TestGroupedSessionGetsItsOwnCheckoutAndDeletesOnlyItsPane(t *testing.T) {
	dir, socket, original, _ := restartFixture(t)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(dir, "ledger.json"))
	run := func(name string, args ...string) string {
		t.Helper()
		out, err := exec.Command(name, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v: %s", name, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	run("git", "init", "-q", dir)
	run("git", "-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "base")
	base := run("git", "-C", dir, "rev-parse", "HEAD")
	runTmux := func(args ...string) string {
		return run("tmux", append([]string{"-S", socket}, args...)...)
	}
	runTmux("respawn-pane", "-k", "-t", original, "-c", dir, filepath.Join(dir, "pane-bin", "claude"), "600")
	launcher := filepath.Join(dir, "scripts", "runtime", "agent-launcher.sh")
	run("mkdir", "-p", filepath.Dir(launcher))
	if err := os.WriteFile(launcher, []byte("#!/bin/bash\n[[ $WEZDECK_FORCE_FRESH_SESSION == 1 ]] || exit 1\necho ready\nexec cat\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", dir)
	t.Setenv("WEZDECK_SESSION_NEW_CMD", "fixture")
	result, err := startGroupedSession("s1", "grok", "answer in a separate conversation", "会话列表答疑")
	if err != nil {
		t.Fatal(err)
	}
	job := waitJob(t, result.(map[string]any)["job"].(string))
	member := job.Worktree
	// one session per worktree: the member has its own generated checkout,
	// cut from the anchor's commit, carrying the group's name
	if job.Stage != "done" || member == dir || !generatedSessionWorktreeName.MatchString(filepath.Base(member)) || job.Warning != "" {
		t.Fatalf("job: %+v", job)
	}
	if got := run("git", "-C", member, "rev-parse", "HEAD"); got != base {
		t.Fatalf("member checkout at %s, want the anchor's %s", got, base)
	}
	branch := run("git", "-C", member, "symbolic-ref", "--short", "HEAD")
	if got := worktreeDescription(dir, branch); got != "会话列表答疑" {
		t.Fatalf("unexpected group name: %q", got)
	}
	// the anchor joins the group it named
	if got := worktreeDescription(dir, run("git", "-C", dir, "symbolic-ref", "--short", "HEAD")); got != "会话列表答疑" {
		t.Fatalf("anchor checkout not in the group: %q", got)
	}
	if !ownedSessionWorktree(dir, member) {
		t.Fatal("member checkout is not marked as generated (处理完 could not recycle it)")
	}
	pane := runTmux("display-message", "-p", "-t", "work:"+filepath.Base(member)+"-grok", "#{pane_id}")
	if pane == original || runTmux("display-message", "-p", "-t", pane, "#{pane_current_path}") != member {
		t.Fatalf("new pane %q did not start in its own checkout %s", pane, member)
	}
	if got := runTmux("capture-pane", "-p", "-t", pane); !strings.Contains(got, "answer in a separate conversation") {
		t.Fatalf("first prompt missing: %s", got)
	}
	debugResult, err := startGroupedSessionWithDebug("s1", "claude", "probe unavailable profile", "", true)
	if err != nil {
		t.Fatal(err)
	}
	debugJob := waitJob(t, debugResult.(map[string]any)["job"].(string))
	if debugJob.Stage != "done" {
		t.Fatalf("debug job: %+v", debugJob)
	}
	if debugJob.Worktree == member || debugJob.Worktree == dir {
		t.Fatalf("second member shares a checkout: %s", debugJob.Worktree)
	}
	debugPane := runTmux("display-message", "-p", "-t", "work:"+filepath.Base(debugJob.Worktree)+"-claude", "#{pane_id}")
	if got := runTmux("show-window-options", "-v", "-t", debugPane, "@wezdeck_debug_unavailable"); got != "1" {
		t.Fatalf("debug override missing from new window: %q", got)
	}
	if got := runTmux("show-window-options", "-v", "-t", debugPane, "@wezterm_window_agent_profile"); got != "claude" {
		t.Fatalf("debug window lost its agent profile: %q", got)
	}
	if _, err := deleteGroupedSession([]byte(`{"id":"s1"}`)); err == nil {
		t.Fatal("delete accepted without confirmation")
	}
	res, err := deleteGroupedSession([]byte(`{"id":"s1","confirm":true}`))
	if err != nil || res.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("delete: %v, %v", res, err)
	}
	if got := runTmux("list-panes", "-a", "-F", "#{pane_id}"); !strings.Contains(got, pane) || !strings.Contains(got, debugPane) || len(strings.Fields(got)) != 2 {
		t.Fatalf("delete affected the sibling pane: %q", got)
	}
	if !sessionWasClosed("s1") {
		t.Fatal("closed session marker missing")
	}
}

func TestGroupReclaimPreservesLocalFilesAndKeepsBranch(t *testing.T) {
	dir, socket, pane, _ := restartFixture(t)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(dir, "ledger.json"))
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, "config"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(dir, "state"))
	platform, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", platform)
	repo := filepath.Join(dir, "repo")
	tree := filepath.Join(dir, ".worktrees", "repo", "group")
	git := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	git("init", "-qb", "main", repo)
	git("-C", repo, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "--allow-empty", "-qm", "initial")
	git("-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	git("-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	git("-C", repo, "worktree", "add", "-qb", "dev/group", tree)
	localFile := filepath.Join(tree, "local.txt")
	if err := os.WriteFile(localFile, []byte("keep this"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := reclaimEmptySessionWorktree(repo, tree); got != "dirty" {
		t.Fatalf("dirty worktree outcome: %s", got)
	}
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", tree,
		filepath.Join(dir, "pane-bin", "claude"), "600").CombinedOutput(); err != nil {
		t.Fatalf("tmux respawn: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "split-window", "-d", "-h", "-t", pane, "-c", tree,
		"bash --noprofile --norc -i").CombinedOutput(); err != nil {
		t.Fatalf("tmux default shell: %v: %s", err, out)
	}
	result, err := deleteGroupedSession([]byte(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("normal delete: %v, %v", result, err)
	}
	if !sessionArchiveAvailable("s1", time.Now()) {
		t.Fatal("session archive marker missing")
	}
	if _, err := os.Stat(localFile); err != nil {
		t.Fatalf("normal delete touched the worktree: %v", err)
	}
	if _, err := deleteGroupedSession([]byte(`{"id":"s1","confirm":true,"force":true}`)); err == nil {
		t.Fatal("force delete must be rejected")
	}
	if _, err := os.Stat(tree); err != nil {
		t.Fatalf("worktree removed: %v", err)
	}
	git("-C", repo, "show-ref", "--verify", "refs/heads/dev/group")
	if repos := knownRepos(); len(repos) != 1 || repos[0].Root != repo {
		t.Fatalf("repository missing after deleting its last session: %+v", repos)
	}
}

func TestGroupReclaimIgnoresGitignoredArtifacts(t *testing.T) {
	dir, socket, pane, _ := restartFixture(t)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(dir, "ledger.json"))
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, "config"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(dir, "state"))
	platform, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", platform)
	repo := filepath.Join(dir, "repo")
	tree := filepath.Join(dir, ".worktrees", "repo", "group")
	git := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	git("init", "-qb", "main", repo)
	if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("node_modules/\ndist/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	git("-C", repo, "add", ".gitignore")
	git("-C", repo, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-qm", "initial")
	git("-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	git("-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	git("-C", repo, "worktree", "add", "-qb", "dev/group", tree)
	if err := os.MkdirAll(filepath.Join(tree, "node_modules", "pkg"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tree, "node_modules", "pkg", "index.js"), []byte("module.exports = 1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tree, "feature.txt"), []byte("squashed\n"), 0600); err != nil {
		t.Fatal(err)
	}
	git("-C", tree, "add", "feature.txt")
	git("-C", tree, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-qm", "feature")
	git("-C", repo, "merge", "--squash", "dev/group")
	git("-C", repo, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-qm", "squash feature")
	git("-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	if got := sessionWorktreeStatus(tree); got != "clean" {
		t.Fatalf("gitignored files marked worktree %q", got)
	}
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", tree,
		filepath.Join(dir, "pane-bin", "claude"), "600").CombinedOutput(); err != nil {
		t.Fatalf("tmux respawn: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "split-window", "-d", "-h", "-t", pane, "-c", tree,
		"bash --noprofile --norc -i").CombinedOutput(); err != nil {
		t.Fatalf("tmux default shell: %v: %s", err, out)
	}
	result, err := deleteGroupedSession([]byte(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("archive with gitignored files: %v, %v", result, err)
	}
	if _, err := os.Stat(filepath.Join(tree, "node_modules", "pkg", "index.js")); err != nil {
		t.Fatalf("ignored file removed: %v", err)
	}
}

func TestGroupDeleteKeepsSecondaryShellWithChild(t *testing.T) {
	dir, socket, pane, _ := restartFixture(t)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(dir, "ledger.json"))
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, "config"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(dir, "state"))
	platform, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", platform)
	repo := filepath.Join(dir, "repo")
	tree := filepath.Join(dir, ".worktrees", "repo", "group")
	git := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	git("init", "-qb", "main", repo)
	git("-C", repo, "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "--allow-empty", "-qm", "initial")
	git("-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	git("-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	git("-C", repo, "worktree", "add", "-qb", "dev/group", tree)
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", tree,
		filepath.Join(dir, "pane-bin", "claude"), "600").CombinedOutput(); err != nil {
		t.Fatalf("tmux respawn: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "split-window", "-d", "-h", "-t", pane, "-c", tree,
		"bash -c 'sleep 600 & wait'").CombinedOutput(); err != nil {
		t.Fatalf("tmux busy shell: %v: %s", err, out)
	}
	result, err := deleteGroupedSession([]byte(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("delete with busy shell: %v, %v", result, err)
	}
	if _, err := os.Stat(tree); err != nil {
		t.Fatalf("busy shell worktree removed: %v", err)
	}
	if out, err := tmux.Command(socket, "list-panes", "-a", "-F", "#{pane_current_command}").Output(); err != nil || !strings.Contains(string(out), "bash") {
		t.Fatalf("busy shell pane removed: %v %s", err, out)
	}
}

func TestWaitForWorktreeReleaseAllowsAgentExit(t *testing.T) {
	tree := t.TempDir()
	process := exec.Command("sleep", "0.8")
	process.Dir = tree
	if err := process.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = process.Process.Kill()
		_ = process.Wait()
	}()
	if !worktreeProcessInUse(tree) {
		t.Fatal("fixture process is not using the worktree")
	}
	if waited := waitForWorktreeRelease(tree, 4*time.Second); waited < 400*time.Millisecond {
		t.Fatalf("returned before the agent exited: %v", waited)
	}
	if worktreeProcessInUse(tree) {
		t.Fatal("worktree still in use after the agent exited")
	}
}

func TestWorktreeProcessInUseFailsClosed(t *testing.T) {
	tree := t.TempDir()
	old := processCwds
	t.Cleanup(func() { processCwds = old })
	processCwds = func() ([]string, error) { return nil, proc.ErrUnsupported }
	if !worktreeProcessInUse(tree) {
		t.Fatal("unreadable process table must count as in use")
	}
	processCwds = func() ([]string, error) { return []string{"/", tree + "-other"}, nil }
	if worktreeProcessInUse(tree) {
		t.Fatal("unrelated cwds must count as free")
	}
	processCwds = func() ([]string, error) { return []string{"/", tree + "/sub"}, nil }
	if !worktreeProcessInUse(tree) {
		t.Fatal("process under the tree must count as in use")
	}
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(tree, link); err != nil {
		t.Fatal(err)
	}
	// lsof / proc report the resolved path; on macOS t.TempDir() itself sits
	// under the /tmp → /private/tmp symlink
	realTree, err := filepath.EvalSymlinks(tree)
	if err != nil {
		t.Fatal(err)
	}
	processCwds = func() ([]string, error) { return []string{realTree + "/sub"}, nil }
	if !worktreeProcessInUse(link) {
		t.Fatal("a symlinked tree path must match the resolved cwd")
	}
}

func TestDeleteArchivedSessionPreservesReusedPane(t *testing.T) {
	dir, socket, pane, attPath := restartFixture(t)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(dir, "ledger.json"))
	run := func(name string, args ...string) {
		t.Helper()
		if out, err := exec.Command(name, args...).CombinedOutput(); err != nil {
			t.Fatalf("%s: %v: %s", name, err, out)
		}
	}
	run("git", "init", "-q", dir)
	run("tmux", "-S", socket, "respawn-pane", "-k", "-t", pane, "-c", dir,
		filepath.Join(dir, "pane-bin", "claude"), "600")
	run("tmux", "-S", socket, "set-option", "-p", "-t", pane, "@wezterm_agent_session_id", "new-session")
	doc := fmt.Sprintf(`{"recent":[{"session_id":"s1","tmux_socket":%q,"tmux_pane":%q,"agent_name":"claude","archived_ts":100}]}`, socket, pane)
	if err := os.WriteFile(attPath, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	entry, _, _, err := sessionGroupTarget("s1")
	if err != nil || entry.ArchivedID != "s1" {
		t.Fatalf("archive fixture: %v", err)
	}
	result, err := deleteGroupedSession([]byte(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archive_only" {
		t.Fatalf("archive delete: %v, %v", result, err)
	}
	if pin, err := sessionPanePin(entry); err != nil || pin != "new-session" {
		t.Fatalf("current pane changed: %q, %v", pin, err)
	}
	visible, err := liveSessions()
	if err != nil || visible["s1"].SessionID != "" {
		t.Fatalf("deleted archive still listed: %v", err)
	}
}
