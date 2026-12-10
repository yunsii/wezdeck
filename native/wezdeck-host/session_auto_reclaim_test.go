package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestArchivedWorktreeCandidatesRequireOwnedExpiredAndUnusedTree(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	repo := filepath.Join(home, "repo")
	tree := filepath.Join(home, "session-test")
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
	now := time.Now()
	if err := markSessionArchived("test", repo, tree); err != nil {
		t.Fatal(err)
	}
	entry := catalogEntry{ID: "test", Worktree: tree}
	catalog := map[string]catalogEntry{"test": entry}
	expired := now.Add(31 * 24 * time.Hour)
	if candidates := archivedWorktreeCandidates(expired, catalog); len(candidates) != 0 {
		t.Fatalf("unmarked tree eligible: %+v", candidates)
	}
	if err := markAutoCreatedWorktree(tree, "dev/session-test", now); err != nil {
		t.Fatal(err)
	}
	if candidates := archivedWorktreeCandidates(now, catalog); len(candidates) != 0 {
		t.Fatalf("recent archive eligible: %+v", candidates)
	}
	if candidates := archivedWorktreeCandidates(expired, catalog); candidates[tree] != repo {
		t.Fatalf("expired owned tree missing: %+v", candidates)
	}
	// Past the grace period but well inside the 30-day archive window: the
	// branch stays, so resume can recreate the checkout and the slot is free.
	if candidates := archivedWorktreeCandidates(now.Add(2*time.Hour), catalog); candidates[tree] != repo {
		t.Fatalf("archived tree past grace missing: %+v", candidates)
	}
	if err := markSessionArchived("sibling", repo, tree); err != nil {
		t.Fatal(err)
	}
	catalog["sibling"] = catalogEntry{ID: "sibling", Worktree: tree}
	if candidates := archivedWorktreeCandidates(now.Add(2*time.Hour), catalog); candidates[tree] != repo {
		t.Fatalf("archived sibling conversation blocked reclaim: %+v", candidates)
	}
	delete(catalog, "sibling")
	catalog["active"] = catalogEntry{ID: "active", Worktree: tree}
	if candidates := archivedWorktreeCandidates(expired, catalog); len(candidates) != 0 {
		t.Fatalf("active conversation tree eligible: %+v", candidates)
	}
	delete(catalog, "active")
	if err := os.Remove(closedSessionMarker("test")); err != nil {
		t.Fatal(err)
	}
	if candidates := archivedWorktreeCandidates(expired, catalog); len(candidates) != 0 {
		t.Fatalf("tree without archive eligible: %+v", candidates)
	}
}

func TestArchivedLegacyCheckoutUsesExactGeneratedIdentity(t *testing.T) {
	repo, tree, id := closedSessionCheckoutFixture(t, true)
	entry := catalogEntry{ID: id, Worktree: tree}
	catalog := map[string]catalogEntry{id: entry}
	if got := archivedWorktreeCandidates(time.Now().Add(31*24*time.Hour), catalog); got[tree] != repo {
		t.Fatalf("legacy generated checkout was not eligible: %+v", got)
	}
	if got := archivedWorktreeCandidates(time.Now(), catalog); len(got) != 0 {
		t.Fatalf("recent archive was eligible: %+v", got)
	}
	if got := archivedWorktreeCandidates(time.Now().Add(2*time.Hour), catalog); got[tree] != repo {
		t.Fatalf("legacy checkout past grace was not eligible: %+v", got)
	}
}
