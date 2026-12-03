package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func TestArchivedCheckoutCanBeIndexedAndRestoredAtOriginalPath(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	repo := filepath.Join(home, "repo")
	tree := filepath.Join(home, ".worktrees", "repo", "session-test")
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-qb", "main", repo)
	run("-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base")
	run("-C", repo, "worktree", "add", "-qb", "dev/session-test", tree)
	if err := rememberSessionRepo(repo); err != nil {
		t.Fatal(err)
	}
	const id = "77777777-7777-4777-8777-777777777777"
	path := codexHistoryFixture(t, home, id, tree)
	if err := markAutoCreatedWorktree(tree, "dev/session-test", time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := markSessionArchived(id, repo, tree); err != nil {
		t.Fatal(err)
	}
	run("-C", repo, "worktree", "remove", tree)
	entries := buildCatalog(home, nil)
	entry, ok := entries[catalogKey("codex", id)]
	if !ok || entry.Cwd != tree || entry.Path != path {
		t.Fatalf("archived checkout absent from catalog: %+v", entries)
	}
	if err := catalogEntryValid(entry); err != nil {
		t.Fatalf("archived checkout should be resumable: %v", err)
	}
	index := filepath.Join(home, "catalog.json")
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", index)
	catalogState.Lock()
	catalogState.path, catalogState.entries = index, entries
	catalogState.checkedAt, catalogState.scanning = time.Now(), false
	catalogState.Unlock()
	t.Cleanup(func() {
		catalogState.Lock()
		catalogState.path = ""
		catalogState.entries = nil
		catalogState.checkedAt = time.Time{}
		catalogState.Unlock()
	})
	result, err := searchSessions(json.RawMessage(`{"q":"session-test"}`))
	if err != nil || result.(map[string]any)["total"] != 1 {
		t.Fatalf("archived checkout missing from search: %v %+v", err, result)
	}
	if err := restoreArchivedCheckout(entry); err != nil {
		t.Fatalf("restore original checkout: %v", err)
	}
	if err := catalogEntryValid(entry); err != nil {
		t.Fatalf("restored checkout invalid: %v", err)
	}
	if _, root, checkout := gitRepoMeta(tree); root != repo || checkout != tree {
		t.Fatalf("checkout identity changed: root=%q tree=%q", root, checkout)
	}
	if _, ok := readSessionArchive(id); !ok {
		t.Fatal("restoration must leave the archive marker until the agent is ready")
	}
}

func TestCatalogOpenRestoresArchivedCheckoutBeforeAgentLaunch(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux unavailable")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(home, "settings"))
	t.Setenv("WEZDECK_AGENT_SESSION_PINS_PATH", filepath.Join(home, "pins.json"))
	writeHistoryFixture(t, filepath.Join(home, "attention.json"), `{"entries":{},"recent":[]}`)
	repo := filepath.Join(home, "repo")
	tree := filepath.Join(home, ".worktrees", "repo", "session-restore")
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-qb", "main", repo)
	run("-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base")
	run("-C", repo, "worktree", "add", "-qb", "dev/session-restore", tree)
	if err := rememberSessionRepo(repo); err != nil {
		t.Fatal(err)
	}
	const id = "88888888-8888-4888-8888-888888888888"
	path := codexHistoryFixture(t, home, id, tree)
	if err := markAutoCreatedWorktree(tree, "dev/session-restore", time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := markSessionArchived(id, repo, tree); err != nil {
		t.Fatal(err)
	}
	run("-C", repo, "worktree", "remove", tree)
	bin := filepath.Join(home, "codex")
	if err := os.Symlink("/bin/sh", bin); err != nil {
		t.Fatal(err)
	}
	launcher := filepath.Join(home, "launcher.sh")
	writeHistoryFixture(t, launcher, "#!/bin/sh\nexec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; cat'\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", launcher)
	repoSource, _ := filepath.Abs("../..")
	t.Setenv("WEZDECK_REPO", repoSource)
	socket := filepath.Join("/tmp", "wd-restore-"+newDiagID())
	t.Setenv("WEZDECK_TMUX_SOCKET", socket)
	t.Cleanup(func() { _ = tmux.Command(socket, "kill-server").Run() })
	entry := catalogEntry{Key: catalogKey("codex", id), ID: id, Agent: "codex", Profile: "codex",
		Cwd: tree, Worktree: tree, RepoRoot: repo, Path: path}
	pane, err := openCatalogEntry(entry)
	if err != nil || pane == "" {
		t.Fatalf("archived session did not resume: pane=%q err=%v", pane, err)
	}
	if _, ok := readSessionArchive(id); ok {
		t.Fatal("ready session still has an archive marker")
	}
	if _, root, checkout := gitRepoMeta(tree); root != repo || checkout != tree {
		t.Fatalf("restored pane used wrong checkout: root=%q checkout=%q", root, checkout)
	}
}

func TestArchivedCheckoutRestoreRefusesUnownedOrOccupiedPath(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	repo := filepath.Join(home, "repo")
	if out, err := exec.Command("git", "init", "-qb", "main", repo).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, out)
	}
	if err := rememberSessionRepo(repo); err != nil {
		t.Fatal(err)
	}
	entry := catalogEntry{ID: "77777777-7777-4777-8777-777777777777", Cwd: filepath.Join(home, "session-test"),
		Worktree: filepath.Join(home, "session-test"), RepoRoot: repo}
	if err := restoreArchivedCheckout(entry); err == nil {
		t.Fatal("unowned checkout was restored")
	}
	if err := os.MkdirAll(entry.Worktree, 0700); err != nil {
		t.Fatal(err)
	}
	if err := restoreArchivedCheckout(entry); err == nil || !strings.Contains(err.Error(), "occupied") {
		t.Fatalf("occupied path was not protected: %v", err)
	}
}

func TestRepoWorktreeLimitCountsLinkedCheckouts(t *testing.T) {
	home := t.TempDir()
	repo := filepath.Join(home, "repo")
	if out, err := exec.Command("git", "init", "-qb", "main", repo).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, out)
	}
	if out, err := exec.Command("git", "-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base").CombinedOutput(); err != nil {
		t.Fatalf("git commit: %v: %s", err, out)
	}
	t.Setenv("WEZDECK_REPO_WORKTREE_LIMIT", "1")
	if err := checkRepoWorktreeLimit(repo); err != nil {
		t.Fatalf("primary checkout should not count: %v", err)
	}
	if out, err := exec.Command("git", "-C", repo, "worktree", "add", "-qb", "dev/test", filepath.Join(home, "linked")).CombinedOutput(); err != nil {
		t.Fatalf("git worktree add: %v: %s", err, out)
	}
	if err := checkRepoWorktreeLimit(repo); err == nil || !strings.Contains(err.Error(), "1/1") {
		t.Fatalf("linked checkout should exhaust limit: %v", err)
	}
	t.Setenv("WEZDECK_REPO_WORKTREE_LIMIT", "invalid")
	if err := checkRepoWorktreeLimit(repo); err == nil {
		t.Fatal("invalid limit accepted")
	}
}

func TestRepositoryCreationLockWaitsForEarlierCreation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	first, err := lockRepoWorktreeCreation(filepath.Join(home, "repo"), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		unlock, err := lockRepoWorktreeCreation(filepath.Join(home, "repo"), time.Second)
		if err == nil {
			unlock()
		}
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("second creation did not wait: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	first()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("second creation remained blocked after release")
	}
}
