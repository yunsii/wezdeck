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

func catalogTestRepo(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "-C", path, "init", "-q").CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, out)
	}
}

func TestGlobalCatalogIndexesTasksAndWorktreeBoundaries(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	state := filepath.Join(home, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	writeHistoryFixture(t, state, `{"entries":{},"recent":[]}`)
	first, second := filepath.Join(home, "first"), filepath.Join(home, "second")
	catalogTestRepo(t, first)
	catalogTestRepo(t, second)
	const codexID = "11111111-1111-4111-8111-111111111111"
	const subagentID = "22222222-2222-4222-8222-222222222222"
	codexHistoryFixture(t, home, codexID, first)
	subagentPath := codexHistoryFixture(t, home, subagentID, first)
	writeHistoryFixture(t, subagentPath, `{"type":"session_meta","payload":{"id":"`+subagentID+`","cwd":"`+first+`","source":{"subagent":{"other":"guardian"}}}}`+"\n")
	const claudeID = "33333333-3333-4333-8333-333333333333"
	claudePath := filepath.Join(home, ".claude", "projects", nonAlnum.ReplaceAllString(first, "-"), claudeID+".jsonl")
	writeHistoryFixture(t, claudePath, `{"type":"user","cwd":"`+first+`","message":{"content":"检查全局会话搜索"}}`+"\n")
	const kimiID = "44444444-4444-4444-8444-444444444444"
	kimiPath := filepath.Join(home, ".config", "claude-profiles", "kimi-home", "projects", nonAlnum.ReplaceAllString(second, "-"), kimiID+".jsonl")
	writeHistoryFixture(t, kimiPath, `{"type":"user","cwd":"`+second+`","message":{"content":"检查 Kimi 历史"}}`+"\n")
	const grokID = "55555555-5555-4555-8555-555555555555"
	grokPath := filepath.Join(home, ".grok", "sessions", strings.ReplaceAll(second, "/", "%2F"), grokID, "chat_history.jsonl")
	writeHistoryFixture(t, grokPath, `{"type":"user","content":"检查 Grok 全局搜索"}`+"\n")
	writeHistoryFixture(t, filepath.Join(home, ".local", "state", "wezdeck", "session-titles.json"),
		`{"version":1,"entries":{"`+codexID+`":{"title":"最终标题","history":[{"title":"最初任务","at":100},{"title":"修复跨仓恢复","at":200},{"title":"最终标题","at":300}]}}}`)
	entries := buildCatalog(home, nil)
	if len(entries) != 4 || entries[catalogKey("codex", subagentID)].ID != "" {
		t.Fatalf("catalog should contain four primary conversations only: %+v", entries)
	}
	if score, matched := catalogMatch(entries[catalogKey("codex", codexID)], "跨仓恢复"); score == 0 || matched != "修复跨仓恢复" {
		t.Fatalf("middle task title was not searchable: score=%d matched=%q", score, matched)
	}
	if entries[catalogKey("claude_kimi", kimiID)].Cwd != second || entries[catalogKey("grok", grokID)].Worktree != second {
		t.Fatalf("profile or worktree mapping failed: %+v", entries)
	}
	index := filepath.Join(home, "catalog.json")
	if err := writeCatalogDisk(index, catalogDisk{Version: 1, IndexedAt: 123, Entries: entries}); err != nil {
		t.Fatal(err)
	}
	if got := readCatalogDisk(index); len(got.Entries) != 4 || got.IndexedAt != 123 {
		t.Fatalf("durable catalog did not round trip: %+v", got)
	}
	if info, err := os.Stat(index); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("catalog must stay private: %v %v", info, err)
	}
	if err := os.RemoveAll(second); err != nil {
		t.Fatal(err)
	}
	if err := catalogEntryValid(entries[catalogKey("claude_kimi", kimiID)]); err == nil {
		t.Fatal("removed worktree was accepted for recovery")
	}
	wrongProfile := entries[catalogKey("claude", claudeID)]
	wrongProfile.Profile = "claude_kimi"
	if err := catalogEntryValid(wrongProfile); err == nil {
		t.Fatal("base Claude transcript was accepted as Kimi")
	}
}

func TestCatalogSearchMatchesTaskAndHidesClosedOrMissingWorktree(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	state := filepath.Join(home, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", filepath.Join(home, "catalog.json"))
	writeHistoryFixture(t, state, `{"entries":{},"recent":[]}`)
	first := filepath.Join(home, "first")
	catalogTestRepo(t, first)
	base := catalogEntry{ID: "11111111-1111-4111-8111-111111111111", Agent: "codex", Profile: "codex",
		Cwd: first, Worktree: first, RepoRoot: first, Path: filepath.Join(home, "rollout.jsonl"), Tasks: []historyTask{{Text: "处理任务轨迹"}}, At: 100}
	writeHistoryFixture(t, base.Path, "transcript fixture\n")
	base.Key = catalogKey(base.Profile, base.ID)
	entries := map[string]catalogEntry{base.Key: base}
	catalogState.Lock()
	catalogState.path = catalogPath()
	catalogState.entries = entries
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
	result, err := searchSessions(json.RawMessage(`{"q":"任务轨迹"}`))
	if err != nil || result.(map[string]any)["total"] != 1 {
		t.Fatalf("task search failed: %v %+v", err, result)
	}
	if err := markSessionArchived(base.ID, first, first); err != nil {
		t.Fatal(err)
	}
	result, err = searchSessions(json.RawMessage(`{"q":"任务轨迹"}`))
	if err != nil || result.(map[string]any)["total"] != 1 {
		t.Fatalf("archived session cannot be recovered: %v %+v", err, result)
	}
	marker, ok := readSessionArchive(base.ID)
	if !ok {
		t.Fatal("archive marker missing")
	}
	marker.ArchivedAt = time.Now().Add(-31 * 24 * time.Hour).UnixMilli()
	data, _ := json.Marshal(marker)
	if err := os.WriteFile(closedSessionMarker(base.ID), data, 0600); err != nil {
		t.Fatal(err)
	}
	result, err = searchSessions(json.RawMessage(`{"q":"任务轨迹"}`))
	if err != nil || result.(map[string]any)["total"] != 0 {
		t.Fatalf("expired archive remained recoverable: %v %+v", err, result)
	}
	if err := markSessionClosed(base.ID); err != nil {
		t.Fatal(err)
	}
	result, err = searchSessions(json.RawMessage(`{"q":"任务轨迹"}`))
	if err != nil || result.(map[string]any)["total"] != 0 {
		t.Fatalf("closed session leaked into search: %v %+v", err, result)
	}
}

func TestCatalogOpenWithoutSourceCreatesManagedPane(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux unavailable")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(home, "settings"))
	t.Setenv("WEZDECK_AGENT_SESSION_PINS_PATH", filepath.Join(home, "pins.json"))
	state := filepath.Join(home, "attention.json")
	index := filepath.Join(home, "catalog.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", index)
	writeHistoryFixture(t, state, `{"entries":{},"recent":[]}`)
	cwd := filepath.Join(home, "repo")
	catalogTestRepo(t, cwd)
	const id = "77777777-7777-4777-8777-777777777777"
	path := codexHistoryFixture(t, home, id, cwd)
	bin := filepath.Join(home, "bin", "codex")
	if err := os.MkdirAll(filepath.Dir(bin), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/bin/sh", bin); err != nil {
		t.Fatal(err)
	}
	launcher := filepath.Join(home, "launcher.sh")
	writeHistoryFixture(t, launcher, "#!/bin/sh\nexec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; cat'\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", launcher)
	repo, _ := filepath.Abs("../..")
	t.Setenv("WEZDECK_REPO", repo)
	socket := filepath.Join("/tmp", "wd-catalog-"+newDiagID())
	t.Setenv("WEZDECK_TMUX_SOCKET", socket)
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", socket, "kill-server").Run() })
	entry := catalogEntry{Key: catalogKey("codex", id), ID: id, Agent: "codex", Profile: "codex",
		Cwd: cwd, Worktree: cwd, RepoRoot: cwd, Path: path, At: time.Now().UnixMilli()}
	catalogState.Lock()
	catalogState.path, catalogState.entries = index, map[string]catalogEntry{entry.Key: entry}
	catalogState.checkedAt, catalogState.scanning = time.Now(), false
	catalogState.Unlock()
	t.Cleanup(func() {
		catalogState.Lock()
		catalogState.path = ""
		catalogState.entries = nil
		catalogState.checkedAt = time.Time{}
		catalogState.Unlock()
	})
	result, err := startCatalogOpen(json.RawMessage(`{"key":"` + entry.Key + `"}`))
	if err != nil {
		t.Fatalf("start global resume: %v", err)
	}
	jobID := result.(map[string]any)["job"].(string)
	deadline := time.Now().Add(20 * time.Second)
	var job catalogOpenJob
	for time.Now().Before(deadline) {
		status, statusErr := catalogOpenStatus(json.RawMessage(`{"job":"` + jobID + `"}`))
		if statusErr != nil {
			t.Fatal(statusErr)
		}
		job = status.(map[string]any)["job"].(catalogOpenJob)
		if job.Stage != "starting" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if job.Stage != "done" || job.SessionID != id || job.Pane == "" {
		t.Fatalf("global resume did not finish: %+v", job)
	}
	if out, err := tmux.Command(socket, "display-message", "-p", "-t", job.Pane, "#{pane_current_path}").Output(); err != nil || strings.TrimSpace(string(out)) != cwd {
		t.Fatalf("resumed pane did not stay in worktree: %q %v", out, err)
	}
	detail, err := sessionDetail(json.RawMessage(`{"id":"` + id + `"}`))
	if err != nil || detail.(map[string]any)["read_only"] == true {
		t.Fatalf("globally resumed session is not writable: %v %v", detail, err)
	}
	if err := tmux.Command(socket, "set-option", "-p", "-t", job.Pane, "@wezterm_pane_role", "agent-cli:grok").Run(); err != nil {
		t.Fatal(err)
	}
	live, err := liveSessions()
	if err != nil || !historyTargetOpen(id, cwd, "codex", live) {
		t.Fatalf("stale pane role hid the running Codex conversation: %v", err)
	}
	const failedID = "88888888-8888-4888-8888-888888888888"
	failedPath := codexHistoryFixture(t, home, failedID, cwd)
	failed := entry
	failed.ID, failed.Key, failed.Path = failedID, catalogKey("codex", failedID), failedPath
	catalogState.Lock()
	catalogState.entries[failed.Key] = failed
	catalogState.Unlock()
	badLauncher := filepath.Join(home, "bad-launcher.sh")
	writeHistoryFixture(t, badLauncher, "#!/bin/sh\nexit 1\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", badLauncher)
	failedStart, err := startCatalogOpen(json.RawMessage(`{"key":"` + failed.Key + `"}`))
	if err != nil {
		t.Fatal(err)
	}
	failedJobID := failedStart.(map[string]any)["job"].(string)
	deadline = time.Now().Add(15 * time.Second)
	failedStage := ""
	for time.Now().Before(deadline) {
		status, _ := catalogOpenStatus(json.RawMessage(`{"job":"` + failedJobID + `"}`))
		failedJob := status.(map[string]any)["job"].(catalogOpenJob)
		failedStage = failedJob.Stage
		if failedJob.Stage == "failed" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if failedStage != "failed" {
		t.Fatalf("failed launcher did not report failure: %s", failedStage)
	}
	panes, _ := tmux.Command(socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if strings.TrimSpace(string(panes)) != job.Pane {
		t.Fatalf("failed global resume left another pane: %q", panes)
	}
}
