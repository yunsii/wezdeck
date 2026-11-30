package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestDeleteLastGeneratedSessionReclaimsCheckout(t *testing.T) {
	home, socket, pane, _ := restartFixture(t)
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	platform, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", platform)
	repo := filepath.Join(home, "repo")
	tree := filepath.Join(home, ".worktrees", "repo", "session-0123456789abcdef")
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
	transcript := filepath.Join(home, ".claude", "projects", nonAlnum.ReplaceAllString(tree, "-"), "s1.jsonl")
	writeHistoryFixture(t, transcript, fmt.Sprintf("{\"type\":\"user\",\"cwd\":%q,\"message\":{\"content\":\"test\"}}\n", tree))
	if out, err := tmuxCmd(socket, "respawn-pane", "-k", "-t", pane, "-c", tree,
		filepath.Join(home, "pane-bin", "claude"), "600").CombinedOutput(); err != nil {
		t.Fatalf("tmux respawn: %v: %s", err, out)
	}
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
