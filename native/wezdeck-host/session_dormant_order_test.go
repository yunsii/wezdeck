package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

// 2026-12-12 16:30: two grok sessions put to sleep jumped to the top of the
// list. Killing grok fires its exit hook, which writes status=done ts=now
// reason=shutdown; the inbox took that as a finished turn. A sleep — and the
// resume that follows — must leave the card's time and order alone.
func TestSleepKeepsListTimeAndOrder(t *testing.T) {
	resetAutoDormant(t)
	dir, socket, pane, attentionFile := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(dir, "agent-profiles"))
	t.Setenv("WEZTERM_MANAGED_SHELL", "/bin/bash")
	t.Setenv("WEZDECK_REPO", dir)
	const id = "66666666-7777-8888-9999-aaaaaaaaaaaa"
	turn := time.Now().Add(-3 * time.Hour).Truncate(time.Second)
	writeEntry := func(status, reason string, ts int64) {
		t.Helper()
		doc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"status":%q,"reason":%q,"ts":%d,"agent_name":"claude"}}}`,
			id, id, socket, pane, status, reason, ts)
		if err := os.WriteFile(attentionFile, []byte(doc), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeEntry("idle", "", turn.Add(-time.Minute).UnixMilli())
	run := func(args ...string) string {
		t.Helper()
		out, err := tmux.Command(socket, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	wrapper := filepath.Join(runtimeDir, "primary-pane-wrapper.sh")
	// job control puts the agent in the foreground group, so tmux names it
	if err := os.WriteFile(wrapper, []byte("set -m\n\"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	run("respawn-pane", "-k", "-t", pane, fmt.Sprintf("bash %q %q 600", wrapper, filepath.Join(dir, "pane-bin", "claude")))
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	run("set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude")
	project := filepath.Join(dir, ".claude", "projects", "-work")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	transcript := filepath.Join(project, id+".jsonl")
	line := fmt.Sprintf(`{"type":"user","cwd":"/work","timestamp":%q,"message":{"role":"user","content":"hi"}}`+"\n", turn.UTC().Format(time.RFC3339Nano))
	if err := os.WriteFile(transcript, []byte(line), 0600); err != nil {
		t.Fatal(err)
	}
	cardOf := func() sessionCard {
		t.Helper()
		list, err := listSessions()
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range list.(map[string]any)["sessions"].([]sessionCard) {
			if c.ID == id {
				return c
			}
		}
		t.Fatalf("session missing from the list: %+v", list)
		return sessionCard{}
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, _, ok := autoDormantPane(id); ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the agent pane should be a sleep candidate")
		}
		time.Sleep(50 * time.Millisecond)
	}
	before := cardOf()
	if before.TmuxPane == "" || before.TS != turn.UnixMilli() || before.TimeSource != "transcript_turn" {
		t.Fatalf("card time should be the turn's own stamp: %+v", before)
	}

	if err := sleepSession(id, "tight: inotify 120/128"); err != nil {
		t.Fatalf("sleep: %v", err)
	}
	// the exit hook's done, and a touched transcript, as seen live
	writeEntry("done", "shutdown", time.Now().UnixMilli())
	if err := os.Chtimes(transcript, time.Now(), time.Now()); err != nil {
		t.Fatal(err)
	}
	slept := cardOf()
	if slept.TS != before.TS || slept.OrderAt != before.OrderAt {
		t.Fatalf("sleep moved the card: before ts=%d order=%d, after ts=%d order=%d (%s)",
			before.TS, before.OrderAt, slept.TS, slept.OrderAt, slept.OrderSource)
	}
	if slept.Status == "done" {
		t.Fatalf("a shutdown is no finished turn: %+v", slept)
	}
	if at := inboxEventAt(attention.Entry{Status: "done", Reason: "shutdown", TS: time.Now().UnixMilli()}); at != 0 {
		t.Fatalf("a shutdown must not land in the inbox, got %d", at)
	}

	// resumed by a send: the agent is back, the entry still holds the shutdown
	agent := fakeAgentBin(t, "claude", "cat")
	launcher := fmt.Sprintf("sleep 0.3\nprintf 'Claude ready\\n'\nexec %q\n", agent)
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	if resumed, err := resumeDormantForSend(id, "test"); err != nil || !resumed {
		t.Fatalf("send-resume: %v %v", resumed, err)
	}
	if !paneHasAgentProcess(socket, pane) {
		t.Fatal("the agent must run in the pane again")
	}
	resumed := cardOf()
	if resumed.TmuxPane == "" {
		t.Fatalf("the resumed agent should list as live: %+v", resumed)
	}
	if resumed.TS != before.TS || resumed.OrderAt != before.OrderAt || resumed.Status == "done" {
		t.Fatalf("resume moved the card: before %+v, after %+v", before, resumed)
	}
}
