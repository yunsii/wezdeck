package main

import (
	"os/exec"
	"path/filepath"
	"testing"
)

func TestRepoCapacityLevel(t *testing.T) {
	cases := []struct {
		count, limit int
		want         string
	}{
		{0, 64, ""}, {51, 64, ""}, {52, 64, "warn"}, {63, 64, "warn"}, {64, 64, "full"}, {70, 64, "full"},
		{2, 5, ""}, {3, 5, "warn"}, {5, 5, "full"},
		{0, 1, "warn"}, {1, 1, "full"},
		{0, 0, ""},
	}
	for _, c := range cases {
		if got := repoCapacityLevel(c.count, c.limit); got != c.want {
			t.Errorf("repoCapacityLevel(%d, %d) = %q, want %q", c.count, c.limit, got, c.want)
		}
	}
}

func TestRepoCapacitiesCountsLinkedCheckoutsOnly(t *testing.T) {
	base := t.TempDir()
	repo := filepath.Join(base, "repo")
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-q", repo)
	run("-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base")
	run("-C", repo, "worktree", "add", "-qb", "dev/a", filepath.Join(base, "a"))
	run("-C", repo, "worktree", "add", "-qb", "dev/b", filepath.Join(base, "b"))

	cards := []sessionCard{{ID: "1", RepoRoot: repo}, {ID: "2", RepoRoot: repo}, {ID: "3"}}
	t.Setenv("WEZDECK_REPO_WORKTREE_LIMIT", "3")
	got := repoCapacities(cards)
	if c, ok := got[repo]; !ok || c.Count != 2 || c.Limit != 3 || c.Level != "warn" {
		t.Fatalf("near limit: %+v", got)
	}
	t.Setenv("WEZDECK_REPO_WORKTREE_LIMIT", "10")
	if got := repoCapacities(cards); len(got) != 0 {
		t.Fatalf("far from limit should be omitted: %+v", got)
	}
	t.Setenv("WEZDECK_REPO_WORKTREE_LIMIT", "2")
	if c := repoCapacities(cards)[repo]; c.Level != "full" {
		t.Fatalf("at limit: %+v", c)
	}
}
