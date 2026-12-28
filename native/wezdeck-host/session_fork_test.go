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

// An earlier Claude chat of a running session continues in a new session
// with its own checkout; the running pane is untouched, and a failed start
// leaves no checkout behind.
func TestForkEarlierChatOfRunningSession(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux unavailable")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(home, "settings"))
	t.Setenv("WEZDECK_AGENT_SESSION_PINS_PATH", filepath.Join(home, "pins.json"))
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	state, index := filepath.Join(home, "attention.json"), filepath.Join(home, "catalog.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", index)
	source, _ := filepath.Abs("../..")
	t.Setenv("WEZDECK_REPO", source)
	cwd := filepath.Join(home, "repo")
	catalogTestRepo(t, cwd)
	if out, err := exec.Command("git", "-C", cwd, "-c", "user.name=T", "-c", "user.email=t@example.com",
		"commit", "--allow-empty", "-qm", "base").CombinedOutput(); err != nil {
		t.Fatalf("commit: %v %s", err, out)
	}
	const oldID = "66666666-6666-4666-8666-666666666671"
	const nowID = "66666666-6666-4666-8666-666666666672"
	path := filepath.Join(home, ".claude", "projects", nonAlnum.ReplaceAllString(cwd, "-"), oldID+".jsonl")
	writeHistoryFixture(t, path, `{"type":"user","sessionId":"`+oldID+`","cwd":"`+cwd+`","message":{"role":"user","content":"旧对话"}}`+"\n")
	writeHistoryFixture(t, filepath.Join(home, ".local", "state", "wezdeck", "session-titles.json"),
		`{"version":1,"entries":{"`+oldID+`":{"title":"旧标题","updated_at":300,"history":[{"title":"第一步","at":100},{"title":"旧标题","at":300}]}}}`)
	bin := filepath.Join(home, "bin", "claude")
	if err := os.MkdirAll(filepath.Dir(bin), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/bin/sh", bin); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(bin)+":"+os.Getenv("PATH"))
	socket := filepath.Join("/tmp", "wd-fork-"+newDiagID())
	t.Setenv("WEZDECK_TMUX_SOCKET", socket)
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", socket, "kill-server").Run() })
	out, err := exec.Command("tmux", "-S", socket, "-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
		"-s", "live", "-c", cwd, bin+" -c 'echo ready; cat'").Output()
	if err != nil {
		t.Fatal(err)
	}
	pane := strings.TrimSpace(string(out))
	_ = tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude").Run()
	writeHistoryFixture(t, state, `{"entries":{"`+nowID+`":{"session_id":"`+nowID+`","tmux_socket":"`+socket+
		`","tmux_session":"live","tmux_pane":"`+pane+`","status":"running","agent_name":"claude"}},"recent":[]}`)
	store := newSessionStore()
	bindChat(store, chatObservation{AgentID: oldID, Pane: paneA, Worktree: cwd}, 1)
	bindChat(store, chatObservation{AgentID: nowID, Prev: oldID, Pane: paneA, Worktree: cwd}, 2)
	raw, _ := json.Marshal(store)
	writeHistoryFixture(t, sessionStorePath(), string(raw))
	entry := catalogEntry{Key: catalogKey("claude", oldID), ID: oldID, Agent: "claude", Profile: "claude",
		Cwd: cwd, Worktree: cwd, RepoRoot: cwd, Path: path, At: time.Now().UnixMilli()}
	catalogState.Lock()
	catalogState.path, catalogState.entries = index, map[string]catalogEntry{entry.Key: entry}
	catalogState.checkedAt, catalogState.scanning = time.Now(), false
	catalogState.Unlock()
	t.Cleanup(func() {
		catalogState.Lock()
		catalogState.path, catalogState.entries, catalogState.checkedAt = "", nil, time.Time{}
		catalogState.Unlock()
	})
	detail, err := searchSessionDetail(json.RawMessage(`{"key":"` + entry.Key + `"}`))
	if err != nil || detail.(map[string]any)["item"].(map[string]any)["can_fork"] != true {
		t.Fatalf("earlier chat cannot continue: %v %v", detail, err)
	}
	fork := func(launcher string) catalogOpenJob {
		t.Helper()
		file := filepath.Join(home, "launcher.sh")
		writeHistoryFixture(t, file, launcher)
		t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", file)
		reply, err := startCatalogOpen(json.RawMessage(`{"key":"` + entry.Key + `","fork":true}`))
		if err != nil {
			t.Fatal(err)
		}
		id := reply.(map[string]any)["job"].(string)
		for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
			status, err := catalogOpenStatus(json.RawMessage(`{"job":"` + id + `"}`))
			if err != nil {
				t.Fatal(err)
			}
			if job := status.(map[string]any)["job"].(catalogOpenJob); job.Stage != "starting" {
				return job
			}
		}
		t.Fatal("fork did not finish")
		return catalogOpenJob{}
	}
	trees := func() string {
		out, _ := exec.Command("git", "-C", cwd, "worktree", "list").Output()
		return string(out)
	}
	if job := fork("exit 1\n"); job.Stage != "failed" || strings.Count(trees(), "\n") != 1 {
		t.Fatalf("failed fork: %+v, worktrees left:\n%s", job, trees())
	}
	if left, _ := filepath.Glob(filepath.Join(home, ".claude", "projects", "*", "*.jsonl")); len(left) != 1 {
		t.Fatalf("failed fork left a transcript copy: %v", left)
	}
	if out, err := tmux.Command(socket, "list-panes", "-a", "-F", "#{pane_id}").Output(); err != nil || strings.TrimSpace(string(out)) != pane {
		t.Fatalf("failed fork must close only its own window: panes %q %v, want %s", out, err, pane)
	}
	job := fork("[ -n \"$WEZDECK_RESUME_SESSION_ID\" ] && [ \"$WEZDECK_RESUME_SESSION_ID\" != " + oldID + " ] || exit 1\nexec " +
		bin + " -c 'echo ready; cat'\n")
	if job.Stage != "done" || job.SessionID == "" || job.SessionID == oldID || job.SessionID == nowID {
		t.Fatalf("fork: %+v", job)
	}
	live, err := liveSessions()
	if err != nil || live[job.SessionID].TmuxPane != job.Pane || live[nowID].TmuxPane != pane {
		t.Fatalf("both conversations must run: %+v %v", live, err)
	}
	if at, _ := tmux.Command(socket, "display-message", "-p", "-t", job.Pane, "#{pane_current_path}").Output(); strings.TrimSpace(string(at)) == cwd || !strings.Contains(string(at), "/.worktrees/repo/session-") {
		t.Fatalf("fork runs in %q", at)
	} // before any message: the page reads the whole old conversation
	page, err := sessionDetail(json.RawMessage(`{"id":"` + job.SessionID + `"}`))
	body, _ := json.Marshal(page)
	if err != nil || !strings.Contains(string(body), "旧对话") {
		t.Fatalf("handed-off session reads empty: %s %v", body, err)
	}
	copied, _ := findTranscript(job.SessionID)
	if raw, _ := os.ReadFile(copied); strings.Contains(string(raw), oldID) || !strings.Contains(string(raw), job.SessionID) {
		t.Fatalf("copy keeps the old id: %s", raw)
	}
	// the search lists the copy in its own checkout, not the original's
	if got := transcriptCwd(copied); !strings.Contains(got, "/.worktrees/repo/session-") {
		t.Fatalf("copy belongs to %q", got)
	}
	if rec := loadAutoTitles()[job.SessionID]; rec.Title != "旧标题" || len(rec.History) != 2 {
		t.Fatalf("title and task history did not come along: %+v", rec)
	}
}

// A copy made before the fork rewrote cwd: its head names the original
// checkout, its folder and later lines the new one.
func TestTranscriptCwdOfCopiedConversation(t *testing.T) {
	const from, to = "/w/.worktrees/r/session-a", "/w/.worktrees/r/session-b"
	path := filepath.Join(t.TempDir(), "projects", nonAlnum.ReplaceAllString(to, "-"), "x.jsonl")
	old := `{"cwd":"` + from + `"}` + "\n" + `{"cwd":"` + from + `/web"}` + "\n"
	writeHistoryFixture(t, path, old+`{"cwd":"`+to+`/web"}`+"\n"+`{"cwd":"`+to+`"}`+"\n")
	if got := transcriptCwd(path); got != to {
		t.Fatalf("got %q", got)
	}
	writeHistoryFixture(t, path, old)
	if got := transcriptCwd(path); got != from {
		t.Fatalf("no line fits: got %q", got)
	}
}
