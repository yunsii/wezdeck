package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

// recycleFixture: a live generated session s1 whose inbox row is in the store.
func recycleFixture(t *testing.T) (socket, pane, repo, tree string) {
	t.Helper()
	_, socket, pane, repo, tree, _ = liveGeneratedSessionFixture(t)
	t.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(t.TempDir(), "sessions.json"))
	if _, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		s.Sessions["w1"] = &wdSession{ID: "w1", CreatedAt: now, Worktree: tree,
			Inbox: &wdInbox{EventAt: now - 1000}}
		s.ByAgent["s1"] = "w1"
		return true
	}); err != nil {
		t.Fatal(err)
	}
	return socket, pane, repo, tree
}

func paneAlive(socket, pane string) bool {
	out, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{pane_id}").Output()
	return err == nil && len(out) > 0
}

func archiveWithRecycle(t *testing.T) map[string]any {
	t.Helper()
	reply, err := writeSessionInbox(json.RawMessage(`{"id":"s1","op":"archive","recycle":true}`))
	if err != nil {
		t.Fatal(err)
	}
	recycle, _ := reply.(map[string]any)["recycle"].(map[string]any)
	return recycle
}

func TestInboxRecycleRemovesDeliveredCheckoutKeepsBranch(t *testing.T) {
	socket, pane, repo, tree := recycleFixture(t)
	inboxRecycleDelay = 50 * time.Millisecond
	t.Cleanup(func() { inboxRecycleDelay = 10 * time.Second })
	if recycle := archiveWithRecycle(t); recycle["pending"] != true {
		t.Fatalf("a clean delivered checkout was not scheduled: %v", recycle)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(tree); os.IsNotExist(err) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("checkout was not removed")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if paneAlive(socket, pane) {
		t.Fatal("agent pane still open")
	}
	// what session search restores from: the branch and the archive marker
	if out, err := exec.Command("git", "-C", repo, "show-ref", "--verify", "refs/heads/dev/session-0123456789abcdef").CombinedOutput(); err != nil {
		t.Fatalf("branch was removed: %v: %s", err, out)
	}
	if _, ok := readSessionArchive("s1"); !ok {
		t.Fatal("no archive marker")
	}
}

func TestInboxRecycleLeavesDirtyCheckoutAndAgent(t *testing.T) {
	socket, pane, _, tree := recycleFixture(t)
	if err := os.WriteFile(filepath.Join(tree, "local.txt"), []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	if recycle := archiveWithRecycle(t); recycle["pending"] != false || recycle["reason"] != "dirty" {
		t.Fatalf("dirty checkout: %v", recycle)
	}
	// the run-time recheck refuses too, without closing the agent
	reply, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true,"only_if_removable":true}`))
	if err != nil || reply.(map[string]any)["recycled"] != false {
		t.Fatalf("only_if_removable acted on a dirty checkout: %v %v", reply, err)
	}
	if !paneAlive(socket, pane) || sessionWasClosed("s1") {
		t.Fatal("the agent was closed")
	}
}

func TestInboxRecycleUndoAndNewEventKeepEverything(t *testing.T) {
	socket, pane, _, tree := recycleFixture(t)
	if recycle := archiveWithRecycle(t); recycle["pending"] != true {
		t.Fatalf("not scheduled: %v", recycle)
	}
	reply, err := writeSessionInbox(json.RawMessage(`{"id":"s1","op":"keep"}`))
	if err != nil || reply.(map[string]any)["kept"] != 1 {
		t.Fatalf("keep: %v %v", reply, err)
	}
	// a new event after 处理完: the timer's run skips
	var archivedAt int64
	if _, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		archivedAt = s.Sessions["w1"].Inbox.ArchivedAt
		s.Sessions["w1"].Inbox.EventAt = archivedAt + 1
		return true
	}); err != nil {
		t.Fatal(err)
	}
	runInboxRecycle("s1", archivedAt)
	if _, err := os.Stat(tree); err != nil || !paneAlive(socket, pane) {
		t.Fatalf("checkout or agent went away: %v", err)
	}
}
