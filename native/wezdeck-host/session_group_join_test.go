package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 在此组新建会话 with another repository picked: the new session starts from
// that repository and both sit in one recorded group.
func TestSessionJoinsTheGroupFromAnotherRepository(t *testing.T) {
	repoA, repoB, _ := spawnFixture(t)
	dir, socket, pane, _ := restartFixture(t)
	for _, key := range []string{"TMUX", "TMUX_PANE", "CLAUDE_CODE_SESSION_ID", "WEZDECK_RESUME_SESSION_ID"} {
		t.Setenv(key, "")
	}
	run := func(name string, args ...string) {
		t.Helper()
		if out, err := exec.Command(name, args...).CombinedOutput(); err != nil {
			t.Fatalf("%s: %v: %s", name, err, out)
		}
	}
	tree := filepath.Join(filepath.Dir(repoA), "station")
	run("git", "-C", repoA, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-qm", "base")
	run("git", "-C", repoA, "worktree", "add", "-q", "-b", "dev/station", tree)
	run("tmux", "-S", socket, "respawn-pane", "-k", "-t", pane, "-c", tree, filepath.Join(dir, "pane-bin", "claude"), "600")

	start := func(args map[string]any) newSessionJob {
		t.Helper()
		body, _ := json.Marshal(args)
		res, err := startNewSession(body)
		if err != nil {
			t.Fatal(err)
		}
		return waitJob(t, res.(map[string]any)["job"].(string))
	}
	stages := func(want ...string) spawnGroup {
		t.Helper()
		var got []string
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
			doc, err := readSpawnGroups()
			if err != nil || len(doc.Groups) != 1 {
				t.Fatalf("groups: %+v, %v", doc.Groups, err)
			}
			got = nil
			for _, m := range doc.Groups[0].Members {
				got = append(got, m.Stage)
			}
			if strings.Join(got, " ") == strings.Join(want, " ") {
				return doc.Groups[0]
			}
		}
		t.Fatalf("stages %v, want %v", got, want)
		return spawnGroup{}
	}
	ask := map[string]any{"anchor_session_id": "s1", "repo": repoB, "group_name": "跨仓库", "prompt": "改另一个仓库\n细节"}

	fail := filepath.Join(repoB, ".fail")
	if err := os.WriteFile(fail, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if job := start(ask); job.Stage != "failed" {
		t.Fatalf("job: %+v", job)
	}
	stages("done", "failed")
	_ = os.Remove(fail)

	// sent again: the failed row goes, the group stays the same one
	job := start(ask)
	if job.Stage != "done" || job.Repo != repoB || job.SpawnGroup == "" || job.AnchorID != "s1" ||
		!strings.HasPrefix(job.Worktree, repoB+"/.worktrees/session-") {
		t.Fatalf("job: %+v", job)
	}
	g := stages("done", "dropped", "done")
	if g.ID != job.SpawnGroup || g.Name != "跨仓库" || g.Members[2].Worktree != job.Worktree || g.Members[2].Title != "改另一个仓库" {
		t.Fatalf("group: %+v", g)
	}
	if got := worktreeDescription(repoA, "dev/station"); got != "跨仓库" {
		t.Fatalf("the source is not in the group it named: %q", got)
	}
	cards := []sessionCard{
		{ID: "s1", RepoRoot: repoA, Worktree: tree},
		{ID: "new", RepoRoot: repoB, Worktree: job.Worktree},
		{ID: "main", RepoRoot: repoA, Worktree: repoA},
	}
	spawnListState(cards, nil)
	if cards[0].SpawnGroup != g.ID || cards[1].SpawnGroup != g.ID || cards[2].SpawnGroup != "" {
		t.Fatalf("cards: %+v", cards)
	}

	// the next one joins by the group's record, whatever it is asked to be called
	delete(ask, "group_name")
	ask["prompt"] = "再来一个"
	start(ask)
	stages("done", "dropped", "done", "done")

	ask["repo"] = filepath.Join(dir, "elsewhere")
	body, _ := json.Marshal(ask)
	if _, err := startNewSession(body); err == nil || !strings.Contains(err.Error(), "not a repository you work in") {
		t.Fatalf("unknown repository: %v", err)
	}
	stages("done", "dropped", "done", "done")
}
