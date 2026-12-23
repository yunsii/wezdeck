package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func spawnWrite(t *testing.T, args map[string]any) (map[string]any, error) {
	t.Helper()
	body, _ := json.Marshal(args)
	res, err := writeSessionSpawn(body)
	out, _ := res.(map[string]any)
	return out, err
}

func waitGroup(t *testing.T, id string, ready func(g spawnGroup) bool) spawnGroup {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if g, err := findSpawnGroup(id); err == nil && ready(g) {
			return g
		}
	}
	g, _ := findSpawnGroup(id)
	t.Fatalf("group did not settle: %+v", g)
	return g
}

// Preview → the leading session's card → start with one task dropped and the
// other edited: the same proposal then starts nowhere else.
func TestSpawnProposalStartsFromTheWeb(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux missing")
	}
	_, repoB, _ := spawnFixture(t)
	plan := spawnPlanJSON(repoB)
	code, _ := previewCode(t, plan)
	previewCode(t, plan) // previewing again keeps one proposal

	groups, proposals := spawnListState([]sessionCard{{ID: "other"}, {ID: "leader-1"}}, nil)
	if len(groups) != 0 || len(proposals) != 1 || proposals[0].SessionID != "leader-1" || proposals[0].Code != code ||
		len(proposals[0].Tasks) != 2 || len(proposals[0].Warnings) != 1 || proposals[0].Warnings[0].Kind != "env" {
		t.Fatalf("list: %+v %+v", groups, proposals)
	}

	dropLeaderEnv() // the relay service has none of the leader's variables
	edit := func(key, goal string) map[string]any {
		return map[string]any{"key": key, "title": "改过的标题", "goal": goal, "base": "origin", "agent": "codex"}
	}
	// r2 waits for next: it cannot start without it
	if _, err := spawnWrite(t, map[string]any{"op": "start", "code": code, "tasks": []any{edit("r2", "并发数可配")}}); err == nil {
		t.Fatal("a task started without the one it depends on")
	}
	res, err := spawnWrite(t, map[string]any{"op": "start", "code": code, "tasks": []any{edit("next", "只升小版本")}})
	if err != nil {
		t.Fatal(err)
	}
	g := waitGroup(t, res["group"].(string), func(g spawnGroup) bool { return g.Members[0].Stage == "done" })
	if len(g.Members) != 1 || g.Members[0].Title != "改过的标题" || !strings.Contains(g.Members[0].Prompt, "只升小版本") ||
		!strings.Contains(g.Members[0].Prompt, "构建通过") {
		t.Fatalf("group: %+v", g)
	}
	if _, err := spawnWrite(t, map[string]any{"op": "start", "code": code, "tasks": []any{edit("next", "x")}}); err == nil {
		t.Fatal("a proposal started twice")
	}
	t.Setenv("CLAUDE_CODE_SESSION_ID", "leader-1")
	t.Setenv("MANAGED_AGENT_PROFILE", "codex")
	if err := runSessionSpawn([]string{"--plan", "-", "--confirm", code}, strings.NewReader(plan), &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "already started") {
		t.Fatalf("confirmed again in chat: %v", err)
	}
	if _, proposals := spawnListState([]sessionCard{{ID: "leader-1"}}, nil); len(proposals) != 0 {
		t.Fatalf("a started proposal is still offered: %+v", proposals)
	}
}

func TestSpawnProposalDismiss(t *testing.T) {
	_, repoB, _ := spawnFixture(t)
	code, _ := previewCode(t, spawnPlanJSON(repoB))
	if _, err := spawnWrite(t, map[string]any{"op": "dismiss", "code": code}); err != nil {
		t.Fatal(err)
	}
	if _, err := spawnWrite(t, map[string]any{"op": "dismiss", "code": code}); err == nil {
		t.Fatal("dismissed twice")
	}
	if _, proposals := spawnListState([]sessionCard{{ID: "leader-1"}}, nil); len(proposals) != 0 {
		t.Fatal("a dismissed proposal is still offered")
	}
}

func TestSpawnMemberRetryAndDrop(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux missing")
	}
	repoA, repoB, _ := spawnFixture(t)
	for _, repo := range []string{repoA, repoB} {
		os.WriteFile(filepath.Join(repo, ".fail"), nil, 0o600)
	}
	plan := spawnPlanJSON(repoB)
	code, _ := previewCode(t, plan)
	_ = runSessionSpawn([]string{"--plan", "-", "--confirm", code}, strings.NewReader(plan), &bytes.Buffer{})
	doc, _ := readSpawnGroups()
	id := doc.Groups[0].ID
	groups, _ := spawnListState(nil, nil)
	if len(groups) != 1 || len(groups[0].Pending) != 2 || groups[0].Pending[0].Stage != "failed" || groups[0].Pending[0].Error == "" {
		t.Fatalf("failed members: %+v", groups)
	}
	if _, err := spawnWrite(t, map[string]any{"op": "drop", "group": id, "member": "r2"}); err != nil {
		t.Fatal(err)
	}
	os.Remove(filepath.Join(repoA, ".fail"))
	if _, err := spawnWrite(t, map[string]any{"op": "retry", "group": id, "member": "next"}); err != nil {
		t.Fatal(err)
	}
	g := waitGroup(t, id, func(g spawnGroup) bool { return g.Members[0].Stage == "done" })
	if g.Members[1].Stage != "dropped" {
		t.Fatalf("retrying one member touched the other: %+v", g)
	}
	if _, err := spawnWrite(t, map[string]any{"op": "drop", "group": id, "member": "next"}); err == nil {
		t.Fatal("a running member was removed")
	}
}

func TestSpawnListTiesCardsAcrossRepositories(t *testing.T) {
	t.Setenv("WEZDECK_SESSION_GROUPS_FILE", filepath.Join(t.TempDir(), "groups.json"))
	now := time.Now().UnixMilli()
	g := spawnGroup{ID: "g-1", Name: "组", Code: "c", Leader: spawnLeader{ID: "lead", Repo: "/a", Worktree: "/a-lead", Joined: true}, Members: []spawnMember{
		{Key: "one", Repo: "/a", Stage: "done", StageAt: now, SessionID: "first-chat", Worktree: "/a-one"},
		{Key: "two", Repo: "/b", Stage: "starting", StageAt: now, Worktree: "/b-two"},
		{Key: "three", Repo: "/b", Stage: "starting", StageAt: now - spawnStartStall.Milliseconds() - 1000},
		{Key: "gone", Repo: "/b", Stage: "done", StageAt: now - time.Hour.Milliseconds(), SessionID: "archived"},
	}}
	if err := addSpawnGroup(g); err != nil {
		t.Fatal(err)
	}
	cards := []sessionCard{
		{ID: "lead", RepoRoot: "/a", Worktree: "/a-lead"},
		{ID: "second-chat", WDSession: "ws", RepoRoot: "/a", Worktree: "/moved"},
		{ID: "new", RepoRoot: "/b", Worktree: "/b-two"},
		{ID: "stranger", RepoRoot: "/b", Worktree: "/b"},
	}
	store := newSessionStore()
	store.ByAgent["first-chat"] = "ws"
	groups, _ := spawnListState(cards, store)
	for i, want := range []struct {
		group string
		order int
	}{{"g-1", 0}, {"g-1", 1}, {"g-1", 2}, {"", 0}} {
		if cards[i].SpawnGroup != want.group || cards[i].SpawnOrder != want.order {
			t.Errorf("%s: %q %d", cards[i].ID, cards[i].SpawnGroup, cards[i].SpawnOrder)
		}
	}
	if len(groups) != 1 || len(groups[0].Pending) != 1 || groups[0].Pending[0].Key != "three" || groups[0].Pending[0].Stage != "stalled" {
		t.Fatalf("pending: %+v", groups)
	}
}

// A session split off its own group while a member of an older one: it leads
// the newer row, else that row is one session and shows as a plain row.
func TestSpawnListNewerGroupTakesItsLeader(t *testing.T) {
	t.Setenv("WEZDECK_SESSION_GROUPS_FILE", filepath.Join(t.TempDir(), "groups.json"))
	now := time.Now().UnixMilli()
	old := spawnGroup{ID: "g-old", Name: "旧", Code: "c1", CreatedAt: now - 1000,
		Leader:  spawnLeader{ID: "root", Repo: "/a", Worktree: "/a-root", Joined: true},
		Members: []spawnMember{{Key: "m", Repo: "/a", Stage: "done", StageAt: now, SessionID: "mid", Worktree: "/a-mid"}}}
	newer := spawnGroup{ID: "g-new", Name: "新", Code: "c2", CreatedAt: now,
		Leader:  spawnLeader{ID: "mid", Repo: "/a", Worktree: "/a-mid", Joined: true},
		Members: []spawnMember{{Key: "n", Repo: "/b", Stage: "done", StageAt: now, SessionID: "leaf", Worktree: "/b-leaf"}}}
	for _, g := range []spawnGroup{old, newer} {
		if err := addSpawnGroup(g); err != nil {
			t.Fatal(err)
		}
	}
	cards := []sessionCard{
		{ID: "root", RepoRoot: "/a", Worktree: "/a-root"},
		{ID: "mid", RepoRoot: "/a", Worktree: "/a-mid"},
		{ID: "leaf", RepoRoot: "/b", Worktree: "/b-leaf"},
	}
	spawnListState(cards, nil)
	for i, want := range []struct {
		group string
		order int
	}{{"g-old", 0}, {"g-new", 0}, {"g-new", 1}} {
		if cards[i].SpawnGroup != want.group || cards[i].SpawnOrder != want.order {
			t.Errorf("%s: %q %d", cards[i].ID, cards[i].SpawnGroup, cards[i].SpawnOrder)
		}
	}
}
