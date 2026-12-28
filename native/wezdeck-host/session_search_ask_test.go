package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// one conversation in ai-video-collection (alias pollo) whose title moved on
// from the zod upgrade, in a catalog the search reads
func askCatalogFixture(t *testing.T) catalogEntry {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	state := filepath.Join(home, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", filepath.Join(home, "catalog.json"))
	writeHistoryFixture(t, state, `{"entries":{},"recent":[]}`)
	repo := filepath.Join(home, "ai-video-collection")
	catalogTestRepo(t, repo)
	tickets := filepath.Join(home, "tickets")
	if err := os.MkdirAll(tickets, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TICKETS_ROOT", tickets)
	writeHistoryFixture(t, filepath.Join(tickets, "config.yml"),
		"targets:\n  ai-video-collection:\n    path: "+repo+"\n    aliases: [avc, pollo, ai-video-collection]\n")
	entry := catalogEntry{ID: "22222222-2222-4222-8222-222222222222", Agent: "claude", Profile: "claude",
		Cwd: repo, Worktree: repo, RepoRoot: repo, RepoLabel: "ai-video-collection",
		Path:  filepath.Join(home, "chat.jsonl"),
		Title: "排查 i18n 文案超限静默失败",
		Tasks: []historyTask{{Text: "推进 zod 4 升级"}, {Text: "排查 i18n 文案超限静默失败"}}, At: 100}
	writeHistoryFixture(t, entry.Path, "transcript fixture\n")
	entry.Key = catalogKey(entry.Profile, entry.ID)
	catalogState.Lock()
	catalogState.path = catalogPath()
	catalogState.entries = map[string]catalogEntry{entry.Key: entry}
	catalogState.indexedAt = time.Now().UnixMilli()
	catalogState.checkedAt = time.Now()
	catalogState.scanning = false
	catalogState.Unlock()
	t.Cleanup(func() {
		catalogState.Lock()
		catalogState.path = ""
		catalogState.entries = nil
		catalogState.checkedAt = time.Time{}
		catalogState.Unlock()
	})
	return entry
}

func searchTotal(t *testing.T, q string) (int, bool) {
	t.Helper()
	result, err := searchSessions(json.RawMessage(`{"q":"` + q + `"}`))
	if err != nil {
		t.Fatal(err)
	}
	reply := result.(map[string]any)
	return reply["total"].(int), reply["partial"].(bool)
}

func TestCatalogSearchRepoAliasAndPartialTerms(t *testing.T) {
	askCatalogFixture(t)
	// a repository alias counts as the repository
	if total, partial := searchTotal(t, "pollo zod"); total != 1 || partial {
		t.Fatalf("alias search: total=%d partial=%t", total, partial)
	}
	// "会话" is in no field: every term no longer has to hit
	if total, partial := searchTotal(t, "pollo zod 会话"); total != 1 || !partial {
		t.Fatalf("partial search: total=%d partial=%t", total, partial)
	}
	// one term alone that misses stays empty, and nothing is "partial"
	if total, _ := searchTotal(t, "kubernetes"); total != 0 {
		t.Fatalf("a miss matched: %d", total)
	}
	if total, partial := searchTotal(t, "kubernetes helm"); total != 0 || partial {
		t.Fatalf("no hit at all: total=%d partial=%t", total, partial)
	}
}

func TestParseSessionAskOutput(t *testing.T) {
	candidates := []catalogCandidate{
		{Item: catalogSearchItem{Key: "a"}}, {Item: catalogSearchItem{Key: "b"}},
	}
	items, err := parseSessionAskOutput("```json\n"+`{"matches":[{"n":2,"why":"  推进\nzod "},{"n":9,"why":"x"},{"n":2,"why":"dup"},{"n":1,"why":"y"}]}`+"\n```", candidates)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || items[0].Key != "b" || items[0].Why != "推进 zod" || items[1].Key != "a" {
		t.Fatalf("got %+v", items)
	}
	if _, err := parseSessionAskOutput("sorry, no idea", candidates); err == nil {
		t.Fatal("prose was accepted")
	}
}

func TestSessionAskJob(t *testing.T) {
	entry := askCatalogFixture(t)
	calls := 0
	var seen string
	prev := runSessionAskFunc
	runSessionAskFunc = func(_ context.Context, input string) (string, string, error) {
		calls++
		seen = input
		return `{"matches":[{"n":1,"why":"12-22 推进 zod 4 升级"}]}`, "claude", nil
	}
	t.Cleanup(func() { runSessionAskFunc = prev })
	if _, err := startSessionAsk(json.RawMessage(`{"q":"  "}`)); err == nil {
		t.Fatal("an empty question was accepted")
	}
	start := func(q string) string {
		result, err := startSessionAsk(json.RawMessage(`{"q":"` + q + `"}`))
		if err != nil {
			t.Fatal(err)
		}
		return result.(map[string]any)["job"].(string)
	}
	id := start("pollo 那个升级 zod 的会话")
	var job askJob
	deadline := time.Now().Add(5 * time.Second)
	for {
		result, err := sessionAskStatus(json.RawMessage(`{"job":"` + id + `"}`))
		if err != nil {
			t.Fatal(err)
		}
		job = result.(map[string]any)["job"].(askJob)
		if job.Stage != "running" || time.Now().After(deadline) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if job.Stage != "done" || len(job.Items) != 1 || job.Items[0].ID != entry.ID ||
		job.Items[0].Why != "12-22 推进 zod 4 升级" || job.Provider != "claude" || job.Candidates != 1 {
		t.Fatalf("job: %+v", job)
	}
	// the agent read the timeline and the alias, not just the title
	for _, want := range []string{"推进 zod 4 升级", "pollo", "[1]"} {
		if !strings.Contains(seen, want) {
			t.Fatalf("input lacks %q:\n%s", want, seen)
		}
	}
	// the same question again (spacing and case aside) reuses the answer
	if again := start("Pollo 那个升级  zod 的会话"); again != id || calls != 1 {
		t.Fatalf("not reused: %s vs %s, %d calls", again, id, calls)
	}
	// asked for fresh, it runs again
	result, err := startSessionAsk(json.RawMessage(`{"q":"pollo 那个升级 zod 的会话","fresh":true}`))
	if err != nil {
		t.Fatal(err)
	}
	fresh := result.(map[string]any)["job"].(string)
	for deadline = time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if r, ok := readAskRecord(fresh); ok && r.Stage == "done" {
			break
		}
	}
	if r, _ := readAskRecord(fresh); fresh == id || calls != 2 || r.Stage != "done" {
		t.Fatalf("fresh: job %s, %d calls, %+v", fresh, calls, r)
	}
}

func TestAskRecords(t *testing.T) {
	entry := askCatalogFixture(t)
	now := time.Now()
	save := func(r askRecord, age time.Duration) {
		t.Helper()
		r.CreatedAt = now.Add(-age).UnixMilli()
		if err := writeAskRecord(r); err != nil {
			t.Fatal(err)
		}
	}
	// another host process that is gone: the search failed, not forever running
	save(askRecord{Job: "gone", Query: "a", Stage: "running", Pid: 1 << 30}, time.Second)
	if r, ok := readAskRecord("gone"); !ok || r.Stage != "failed" || r.Error == "" {
		t.Fatalf("interrupted: %+v", r)
	}
	save(askRecord{Job: "live", Query: "b", Stage: "running", Pid: os.Getpid()}, time.Second)
	if r, _ := readAskRecord("live"); r.Stage != "running" {
		t.Fatalf("running: %+v", r)
	}
	// rows come from today's catalog; a conversation gone since is left out
	save(askRecord{Job: "done", Query: "c", Stage: "done",
		Picks: []askPick{{Key: entry.Key, Why: "w"}, {Key: "claude:gone", Why: "x"}}}, time.Hour)
	result, err := sessionAskStatus(json.RawMessage(`{"job":"done"}`))
	if err != nil {
		t.Fatal(err)
	}
	if job := result.(map[string]any)["job"].(askJob); len(job.Items) != 1 || job.Items[0].Title != entry.Title || job.Items[0].Why != "w" {
		t.Fatalf("rows: %+v", job)
	}
	picks := []askPick{{Key: entry.Key}}
	for _, c := range []struct {
		r    askRecord
		age  time.Duration
		want bool
	}{
		{askRecord{Stage: "done", Picks: picks}, time.Hour, true},
		{askRecord{Stage: "done", Picks: picks}, 25 * time.Hour, false},
		{askRecord{Stage: "done"}, time.Minute, true},
		{askRecord{Stage: "done"}, time.Hour, false},
		{askRecord{Stage: "failed"}, time.Second, false},
	} {
		c.r.CreatedAt = now.Add(-c.age).UnixMilli()
		if c.r.reusable() != c.want {
			t.Fatalf("reusable %+v at %s: want %t", c.r, c.age, c.want)
		}
	}
	save(askRecord{Job: "old", Query: "d", Stage: "done"}, 8*24*time.Hour)
	listAskRecords()
	if _, ok := readAskRecord("old"); ok {
		t.Fatal("an expired search was kept")
	}
	if _, ok := readAskRecord("../catalog"); ok {
		t.Fatal("a path was accepted as a job")
	}
	info, err := os.Stat(filepath.Join(askDir(), "done.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the question is not private: %v %v", info, err)
	}
}
