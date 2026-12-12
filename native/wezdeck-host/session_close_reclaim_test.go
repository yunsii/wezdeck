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
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func liveGeneratedSessionFixture(t *testing.T) (home, socket, pane, repo, tree, transcript string) {
	t.Helper()
	home, socket, pane, _ = restartFixture(t)
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	platform, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", platform)
	repo = filepath.Join(home, "repo")
	tree = filepath.Join(home, ".worktrees", "repo", "session-0123456789abcdef")
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-qb", "main", repo)
	run("-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base")
	run("-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	run("-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	run("-C", repo, "worktree", "add", "-qb", "dev/session-0123456789abcdef", tree)
	if err := markAutoCreatedWorktree(tree, "dev/session-0123456789abcdef", time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	transcript = filepath.Join(home, ".claude", "projects", nonAlnum.ReplaceAllString(tree, "-"), "s1.jsonl")
	writeHistoryFixture(t, transcript, fmt.Sprintf("{\"type\":\"user\",\"cwd\":%q,\"message\":{\"content\":\"test\"}}\n", tree))
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", tree,
		filepath.Join(home, "pane-bin", "claude"), "600").CombinedOutput(); err != nil {
		t.Fatalf("tmux respawn: %v: %s", err, out)
	}
	return home, socket, pane, repo, tree, transcript
}

func TestDeleteLastGeneratedSessionReclaimsCheckout(t *testing.T) {
	_, _, _, _, tree, transcript := liveGeneratedSessionFixture(t)
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "removed" {
		t.Fatalf("close did not reclaim checkout: %v %v", result, err)
	}
	if _, err := os.Stat(tree); !os.IsNotExist(err) {
		t.Fatalf("checkout still exists: %v", err)
	}
	if _, err := os.Stat(transcript); err != nil {
		t.Fatalf("conversation transcript was lost: %v", err)
	}
}

func TestDeleteDirtySessionNeedsSecondDecision(t *testing.T) {
	_, socket, pane, _, tree, _ := liveGeneratedSessionFixture(t)
	local := filepath.Join(tree, "local.txt")
	if err := os.WriteFile(local, []byte("keep me"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil {
		t.Fatal(err)
	}
	review := result.(map[string]any)
	if review["needs_confirmation"] != true || review["reason"] != "dirty" || review["expected_head"] == "" || review["expected_status"] == "" {
		t.Fatalf("dirty checkout was not presented for review: %+v", review)
	}
	if sessionWasClosed("s1") {
		t.Fatal("first confirmation archived the session")
	}
	if out, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{pane_id}").Output(); err != nil || string(out) == "" {
		t.Fatalf("first confirmation closed the pane: %v", err)
	}
	result, err = deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true,"keep_worktree":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("keep decision failed: %v %v", result, err)
	}
	if got, err := os.ReadFile(local); err != nil || string(got) != "keep me" {
		t.Fatalf("local file was removed: %q %v", got, err)
	}
}

func TestDeleteDiscardRechecksFilesAndRetainsBranch(t *testing.T) {
	_, _, _, repo, tree, transcript := liveGeneratedSessionFixture(t)
	local := filepath.Join(tree, "local.txt")
	if err := os.WriteFile(local, []byte("first"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil {
		t.Fatal(err)
	}
	review := result.(map[string]any)
	request := func() json.RawMessage {
		body, _ := json.Marshal(map[string]any{"id": "s1", "confirm": true, "discard_worktree": true,
			"expected_head": review["expected_head"], "expected_status": review["expected_status"]})
		return body
	}
	if err := os.WriteFile(local, []byte("later"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := deleteGroupedSession(request()); err == nil || sessionWasClosed("s1") {
		t.Fatalf("changed files were not rechecked: %v", err)
	}
	if err := os.WriteFile(local, []byte("first"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err = deleteGroupedSession(request())
	if err != nil || result.(map[string]any)["worktree_outcome"] != "removed" {
		t.Fatalf("confirmed discard failed: %v %v", result, err)
	}
	if _, err := os.Stat(tree); !os.IsNotExist(err) {
		t.Fatalf("checkout still present: %v", err)
	}
	if out, err := exec.Command("git", "-C", repo, "show-ref", "--verify", "refs/heads/dev/session-0123456789abcdef").CombinedOutput(); err != nil {
		t.Fatalf("branch was removed: %v: %s", err, out)
	}
	if _, err := os.Stat(transcript); err != nil {
		t.Fatalf("transcript was removed: %v", err)
	}
}

func TestDeleteUndeliveredSessionOffersKeepOrDiscard(t *testing.T) {
	_, _, _, repo, tree, _ := liveGeneratedSessionFixture(t)
	if err := os.WriteFile(filepath.Join(tree, "feature.txt"), []byte("unmerged\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "-C", tree, "add", "feature.txt").CombinedOutput(); err != nil {
		t.Fatalf("git add: %v: %s", err, out)
	}
	if out, err := exec.Command("git", "-C", tree, "-c", "user.name=Test", "-c", "user.email=test@example.com",
		"commit", "-qm", "unmerged").CombinedOutput(); err != nil {
		t.Fatalf("git commit: %v: %s", err, out)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil {
		t.Fatal(err)
	}
	review := result.(map[string]any)
	if review["needs_confirmation"] != true || review["reason"] != "undelivered" || sessionWasClosed("s1") {
		t.Fatalf("unmerged checkout was not offered for review: %+v", review)
	}
	body, _ := json.Marshal(map[string]any{"id": "s1", "confirm": true, "discard_worktree": true,
		"expected_head": review["expected_head"], "expected_status": review["expected_status"]})
	result, err = deleteGroupedSession(body)
	if err != nil || result.(map[string]any)["worktree_outcome"] != "removed" {
		t.Fatalf("unmerged checkout was not discarded after confirmation: %v %v", result, err)
	}
	if out, err := exec.Command("git", "-C", repo, "show-ref", "--verify", "refs/heads/dev/session-0123456789abcdef").CombinedOutput(); err != nil {
		t.Fatalf("unmerged branch was lost: %v: %s", err, out)
	}
}

func TestDeleteDirtySessionWithSiblingKeepsCheckout(t *testing.T) {
	_, _, _, _, tree, _ := liveGeneratedSessionFixture(t)
	const sibling = "88888888-8888-4888-8888-888888888888"
	codexHistoryFixture(t, os.Getenv("HOME"), sibling, tree)
	if err := os.WriteFile(filepath.Join(tree, "local.txt"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["needs_confirmation"] == true || result.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("sibling conversation should block the discard prompt: %v %v", result, err)
	}
	if _, err := os.Stat(tree); err != nil {
		t.Fatalf("sibling checkout was removed: %v", err)
	}
}

func TestDeleteUnverifiedDeliveryNeedsDecision(t *testing.T) {
	home, _, _, _, tree, _ := liveGeneratedSessionFixture(t)
	probe := filepath.Join(home, "unknown-idle")
	if err := os.WriteFile(probe, []byte("#!/bin/sh\necho state=unknown\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_WORKTREE_TASK_CMD", probe)
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil {
		t.Fatal(err)
	}
	review := result.(map[string]any)
	if review["needs_confirmation"] != true || review["reason"] != "unverified" || review["can_discard"] != true || sessionWasClosed("s1") {
		t.Fatalf("unknown delivery was treated as safe: %+v", review)
	}
	result, err = deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true,"keep_worktree":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archived" {
		t.Fatalf("keeping an unverified checkout failed: %v %v", result, err)
	}
	if _, err := os.Stat(tree); err != nil {
		t.Fatalf("unverified checkout was removed: %v", err)
	}
}

func closedSessionCheckoutFixture(t *testing.T, legacy bool) (repo, tree, id string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	t.Setenv("WEZDECK_REPO_WORKTREE_LIMIT", "64")
	if err := os.WriteFile(filepath.Join(home, "attention.json"), []byte(`{"entries":{},"recent":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	repo = filepath.Join(home, "repo")
	tree = filepath.Join(home, ".worktrees", "repo", "session-0123456789abcdef")
	id = "77777777-7777-4777-8777-777777777777"
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-qb", "main", repo)
	run("-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base")
	run("-C", repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	run("-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	run("-C", repo, "worktree", "add", "-qb", "dev/session-0123456789abcdef", tree)
	if err := rememberSessionRepo(repo); err != nil {
		t.Fatal(err)
	}
	codexHistoryFixture(t, home, id, tree)
	if !legacy {
		if err := markAutoCreatedWorktree(tree, "dev/session-0123456789abcdef", time.Now().Add(-time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	if err := markSessionArchived(id, repo, tree); err != nil {
		t.Fatal(err)
	}
	return repo, tree, id
}

func TestClosedSessionReclaimsMarkedAndLegacyCheckouts(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		name := "marked"
		if legacy {
			name = "legacy"
		}
		t.Run(name, func(t *testing.T) {
			repo, tree, id := closedSessionCheckoutFixture(t, legacy)
			if got := reclaimClosedSessionWorktree(id, repo, tree); got != "removed" {
				t.Fatalf("checkout was retained: %s", got)
			}
			if _, err := os.Stat(tree); !os.IsNotExist(err) {
				t.Fatalf("checkout still present: %v", err)
			}
			entry := buildCatalog(os.Getenv("HOME"), nil)[catalogKey("codex", id)]
			if entry.Cwd != tree {
				t.Fatalf("archived conversation lost from catalog: %+v", entry)
			}
			if err := restoreArchivedCheckout(entry); err != nil {
				t.Fatalf("archived conversation cannot restore its checkout: %v", err)
			}
		})
	}
}

func TestClosedSessionKeepsOtherConversationAndLocalChanges(t *testing.T) {
	repo, tree, id := closedSessionCheckoutFixture(t, false)
	const sibling = "88888888-8888-4888-8888-888888888888"
	codexHistoryFixture(t, os.Getenv("HOME"), sibling, tree)
	if got := reclaimClosedSessionWorktree(id, repo, tree); got != "other_conversation" {
		t.Fatalf("unarchived sibling was ignored: %s", got)
	}
	if err := markSessionArchived(sibling, repo, tree); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tree, "local.txt"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := reclaimClosedSessionWorktree(id, repo, tree); got != "dirty" {
		t.Fatalf("local work was not protected: %s", got)
	}
}

func TestClosedSessionKeepsUndeliveredCommit(t *testing.T) {
	repo, tree, id := closedSessionCheckoutFixture(t, false)
	if err := os.WriteFile(filepath.Join(tree, "feature.txt"), []byte("pending\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "-C", tree, "add", "feature.txt").CombinedOutput(); err != nil {
		t.Fatalf("git add: %v: %s", err, out)
	}
	if out, err := exec.Command("git", "-C", tree, "-c", "user.name=Test", "-c", "user.email=test@example.com",
		"commit", "-qm", "pending").CombinedOutput(); err != nil {
		t.Fatalf("git commit: %v: %s", err, out)
	}
	if got := reclaimClosedSessionWorktree(id, repo, tree); got != "undelivered" {
		t.Fatalf("unmerged commit was not protected: %s", got)
	}
}

func TestLegacyCheckoutRequiresExactGeneratedPath(t *testing.T) {
	repo, tree, id := closedSessionCheckoutFixture(t, true)
	if !legacySessionWorktree(repo, tree) {
		t.Fatal("generated legacy checkout was not recognized")
	}
	other := filepath.Join(filepath.Dir(tree), "session-manual")
	if legacySessionWorktreePath(repo, other) {
		t.Fatal("arbitrary session directory was recognized")
	}
	if got := reclaimClosedSessionWorktree(id, repo, filepath.Join(filepath.Dir(repo), "session-0123456789abcdef")); got != "unmanaged" {
		t.Fatalf("noncanonical checkout was accepted: %s", got)
	}
}

// dormantShell puts a shell pinned to s1 and marked dormant in pane, the way
// auto dormancy leaves a session after ending its agent.
func dormantShell(t *testing.T, socket, pane, cwd string) {
	t.Helper()
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", cwd,
		"bash --noprofile --norc -i").CombinedOutput(); err != nil {
		t.Fatalf("respawn shell: %v: %s", err, out)
	}
	for _, kv := range [][2]string{{"@wezterm_agent_session_id", "s1"}, {"@wezdeck_dormant", "1"}} {
		if out, err := tmux.Command(socket, "set-option", "-p", "-t", pane, kv[0], kv[1]).CombinedOutput(); err != nil {
			t.Fatalf("set %s: %v: %s", kv[0], err, out)
		}
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		if _, _, command, _, _, alive := paneState(attention.Entry{TmuxSocket: socket, TmuxPane: pane}); alive && command == "bash" {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("pane did not settle on a shell")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestDeleteDormantSessionClosesPaneAndReclaimsCheckout(t *testing.T) {
	_, socket, pane, _, tree, transcript := liveGeneratedSessionFixture(t)
	dormantShell(t, socket, pane, tree)
	var row string
	hostlog.SetRelay(func(event, format string, args ...any) {
		if event == "session_delete" {
			row = fmt.Sprintf(format, args...)
		}
	})
	t.Cleanup(func() { hostlog.SetRelay(nil) })
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "removed" {
		t.Fatalf("dormant session did not close: %v %v", result, err)
	}
	// each step's time, so a slow archive's row says which step was slow
	for _, field := range []string{"duration_ms=", "target_ms=", "guard_ms=", "safety_ms=", "panes_ms=", "snapshot_ms=",
		"kill_ms=", "recheck_ms=", "release_wait_ms=", "reclaim_check_ms=", "git_remove_ms="} {
		if !strings.Contains(row, field) {
			t.Fatalf("session_delete row lacks %s: %q", field, row)
		}
	}
	if _, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{pane_id}").Output(); err == nil {
		t.Fatal("dormant pane survived the archive")
	}
	if _, err := os.Stat(tree); !os.IsNotExist(err) {
		t.Fatalf("checkout still exists: %v", err)
	}
	if _, err := os.Stat(transcript); err != nil {
		t.Fatalf("conversation transcript was lost: %v", err)
	}
}

// 2026-12-12: attention.json still named the pane the session had left; that
// pane now ran another session, and the dormant one sat in a new pane.
func TestDeleteDormantSessionFollowsMovedPin(t *testing.T) {
	home, socket, oldPane, _, tree, _ := liveGeneratedSessionFixture(t)
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", oldPane, "-c", home,
		filepath.Join(home, "pane-bin", "claude"), "600").CombinedOutput(); err != nil {
		t.Fatalf("respawn old pane: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "set-option", "-p", "-t", oldPane, "@wezterm_agent_session_id", "other").CombinedOutput(); err != nil {
		t.Fatalf("pin old pane: %v: %s", err, out)
	}
	out, err := tmux.Command(socket, "new-window", "-d", "-t", "work", "-P", "-F", "#{pane_id}", "-c", tree, "sleep 600").Output()
	if err != nil {
		t.Fatalf("new window: %v", err)
	}
	pane := strings.TrimSpace(string(out))
	dormantShell(t, socket, pane, tree)
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "removed" {
		t.Fatalf("moved dormant session did not close: %v %v", result, err)
	}
	if got, _ := tmux.Command(socket, "list-panes", "-a", "-F", "#{pane_id}").Output(); strings.Contains(string(got), pane+"\n") {
		t.Fatalf("dormant pane survived the archive: %q", got)
	}
	if got, err := tmux.Command(socket, "display-message", "-p", "-t", oldPane, "#{@wezterm_agent_session_id}").Output(); err != nil || strings.TrimSpace(string(got)) != "other" {
		t.Fatalf("the other session's pane was touched: %v %q", err, got)
	}
}

func TestPhaseTimerNilIsNoop(t *testing.T) {
	var p *phaseTimer
	p.mark("x")
	if p.String() != "" {
		t.Fatal("nil timer printed phases")
	}
	q := newPhaseTimer()
	q.mark("a")
	q.mark("b")
	if got := q.String(); !strings.HasPrefix(got, "a_ms=") || !strings.Contains(got, " b_ms=") {
		t.Fatalf("phases = %q", got)
	}
}
