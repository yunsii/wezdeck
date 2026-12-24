package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

// Cold restore leaves a Claude conversation as a dormant shell (no agent
// process). The detail offers it as dormant, a disabled profile keeps it a
// shell, and recovery resumes it with the pane's own profile.
func TestDormantClaudeShellResumesOnRecover(t *testing.T) {
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	profiles := filepath.Join(dir, "agent-profiles")
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", profiles)
	const id = "66666666-7777-8888-9999-aaaaaaaaaaaa"
	doc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"status":"idle","ts":%d,"agent_name":"claude"}}}`,
		id, id, socket, pane, time.Now().UnixMilli())
	if err := os.WriteFile(attention, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) string {
		t.Helper()
		out, err := tmux.Command(socket, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	run("respawn-pane", "-k", "-t", pane, "exec bash --noprofile --norc -i")
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	run("set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude_kimi")
	run("set-option", "-p", "-t", pane, "@wezdeck_dormant", "1")
	project := filepath.Join(dir, ".config", "claude-profiles", "kimi-home", "projects", "-work")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	line := `{"type":"user","cwd":"/work","message":{"role":"user","content":"hi"}}` + "\n"
	if err := os.WriteFile(filepath.Join(project, id+".jsonl"), []byte(line), 0600); err != nil {
		t.Fatal(err)
	}
	detail := func() map[string]any {
		t.Helper()
		result, err := sessionDetail(json.RawMessage(fmt.Sprintf(`{"id":%q}`, id)))
		if err != nil {
			t.Fatal(err)
		}
		return result.(map[string]any)
	}

	if err := os.MkdirAll(profiles, 0700); err != nil {
		t.Fatal(err)
	}
	disabled := filepath.Join(profiles, "claude_kimi.json")
	if err := os.WriteFile(disabled, []byte(`{"disabled":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	if d := detail(); d["read_only"] != true || d["can_recover"] == true || d["dormant"] == true {
		t.Fatalf("a disabled profile must stay a read-only shell, got %#v", d)
	}
	recoverArgs := json.RawMessage(fmt.Sprintf(`{"id":%q,"recover":true}`, id))
	if _, err := restartSession(recoverArgs); err == nil {
		t.Fatal("a disabled profile must not be started by recovery")
	}
	if err := os.Remove(disabled); err != nil {
		t.Fatal(err)
	}
	if d := detail(); d["read_only"] != true || d["can_recover"] != true || d["dormant"] != true {
		t.Fatalf("dormant pinned shell should offer on-open recovery, got %#v", d)
	}

	t.Setenv("WEZDECK_REPO", dir)
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runtimeDir, "primary-pane-wrapper.sh"), []byte("exec \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	claude := filepath.Join(dir, "pane-bin", "claude")
	launcher := fmt.Sprintf("[[ \"$WEZDECK_RESUME_SESSION_ID\" == %q && \"$1\" == claude_kimi ]] || exit 1\nsleep 0.3\nprintf 'Claude ready\\n'\nexec %q 60\n", id, claude)
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := restartSession(recoverArgs); err != nil {
		t.Fatalf("dormant Claude should resume: %v", err)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_dormant"); got != "" {
		t.Fatalf("a resumed pane must drop the dormant marker, got %q", got)
	}
	if d := detail(); d["read_only"] == true || d["dormant"] == true {
		t.Fatalf("resumed pane should be writable, got %#v", d)
	}
}

// dormantSendFixture: a cold-restored dormant Claude pane (pinned shell,
// transcript on disk) and a launcher stub for its recovery.
func dormantSendFixture(t *testing.T, id string, launcher func(dir string) string) (socket, pane string, run func(...string) string) {
	t.Helper()
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(dir, "agent-profiles"))
	t.Setenv("WEZDECK_SENT_MESSAGES", filepath.Join(dir, "sent-messages.json"))
	t.Setenv("WEZDECK_DEFERRED_MESSAGES", filepath.Join(dir, "deferred-messages.json"))
	t.Setenv("WEZDECK_REPO", dir)
	doc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"status":"idle","ts":%d,"agent_name":"claude"}}}`,
		id, id, socket, pane, time.Now().Add(-2*time.Hour).UnixMilli())
	if err := os.WriteFile(attention, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	run = func(args ...string) string {
		t.Helper()
		out, err := tmux.Command(socket, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	run("respawn-pane", "-k", "-t", pane, "exec bash --noprofile --norc -i")
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	run("set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude")
	run("set-option", "-p", "-t", pane, "@wezdeck_dormant", "1")
	run("set-option", "-p", "-t", pane, "@wezdeck_dormant_reason", "inotify 120/128")
	project := filepath.Join(dir, ".claude", "projects", "-work")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	line := `{"type":"user","cwd":"/work","message":{"role":"user","content":"hi"}}` + "\n"
	if err := os.WriteFile(filepath.Join(project, id+".jsonl"), []byte(line), 0600); err != nil {
		t.Fatal(err)
	}
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runtimeDir, "primary-pane-wrapper.sh"), []byte("exec \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher(dir)), 0700); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for !resumablePaneFor(id) {
		if time.Now().After(deadline) {
			t.Fatal("fixture pane should be dormant and resumable")
		}
		time.Sleep(50 * time.Millisecond)
	}
	return socket, pane, run
}

func outboxFor(t *testing.T, id string) []sentRecord {
	t.Helper()
	var out []sentRecord
	for _, rec := range loadOutboxDisk().Items {
		if rec.SessionID == id {
			out = append(out, rec)
		}
	}
	return out
}

// A message to a dormant session resumes its agent first and is delivered
// to the agent, not typed into the shell that stood in for it.
func TestSendToDormantSessionResumesThenDelivers(t *testing.T) {
	const id = "88888888-9999-aaaa-bbbb-cccccccccccc"
	agent := fakeAgentBin(t, "claude", "cat")
	socket, pane, run := dormantSendFixture(t, id, func(string) string {
		return fmt.Sprintf("[[ \"$WEZDECK_RESUME_SESSION_ID\" == %q && \"$1\" == claude ]] || exit 1\nsleep 0.3\nprintf 'Claude ready\\n'\nexec %q\n", id, agent)
	})
	res, err := sendToSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"text":"hello after sleep","client_op":"0b9f6a52-1c1d-4e2f-9a3b-111111111111"}`, id)))
	if err != nil {
		t.Fatalf("a send to a dormant session should resume and deliver: %v", err)
	}
	if res.(map[string]any)["resumed"] != true {
		t.Fatalf("reply should say the session was resumed, got %#v", res)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_dormant"); got != "" {
		t.Fatalf("resumed pane must drop the dormant marker, got %q", got)
	}
	if !paneHasAgentProcess(socket, pane) {
		t.Fatal("the agent must run in the pane")
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		screen := run("capture-pane", "-p", "-t", pane)
		if strings.Count(screen, "hello after sleep") >= 2 { // tty echo, then the agent (cat)
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("message never reached the agent:\n%s", screen)
		}
		time.Sleep(50 * time.Millisecond)
	}
	recs := outboxFor(t, id)
	if len(recs) != 1 || recs[0].Status != "pending" || recs[0].Text != "hello after sleep" {
		t.Fatalf("one pending outbox record expected, got %#v", recs)
	}
	// a later recovery of the running agent is still refused, not replayed
	if _, err := restartSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"recover":true}`, id))); err == nil {
		t.Fatal("recovering a running agent must be refused")
	}
	// a second send goes straight to the running agent
	res, err = sendToSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"text":"second"}`, id)))
	if err != nil || res.(map[string]any)["resumed"] != nil {
		t.Fatalf("a live session is not resumed again: %#v %v", res, err)
	}
}

// A failed resume keeps the message: the outbox holds it as failed with the
// reason (已发送 shows and resends it), and nothing reaches the shell.
func TestSendToDormantSessionKeepsMessageWhenResumeFails(t *testing.T) {
	const id = "99999999-aaaa-bbbb-cccc-dddddddddddd"
	dormantSendFixture(t, id, func(string) string { return "exit 1\n" })
	_, err := sendToSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"text":"kept for retry","client_op":"0b9f6a52-1c1d-4e2f-9a3b-222222222222"}`, id)))
	if err == nil || !strings.Contains(err.Error(), "could not be resumed") {
		t.Fatalf("a failed resume must fail the send with its reason, got %v", err)
	}
	recs := outboxFor(t, id)
	if len(recs) != 1 || recs[0].Status != "failed" || recs[0].Text != "kept for retry" ||
		!strings.Contains(recs[0].Error, "could not be resumed") || recs[0].ClientOp != "0b9f6a52-1c1d-4e2f-9a3b-222222222222" {
		t.Fatalf("the message must stay in the outbox as failed, got %#v", recs)
	}
}

// A manual 恢复 (or another send) resumes a dormant session; a send that arrives while
// that recovery runs waits for it and is delivered to the agent.
func TestSendDuringManualResumeWaitsAndDelivers(t *testing.T) {
	const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	agent := fakeAgentBin(t, "claude", "cat")
	_, pane, run := dormantSendFixture(t, id, func(string) string {
		return fmt.Sprintf("[[ \"$WEZDECK_RESUME_SESSION_ID\" == %q ]] || exit 1\nsleep 0.6\nprintf 'Claude ready\\n'\nexec %q\n", id, agent)
	})
	done := make(chan error, 1)
	go func() {
		_, err := restartSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"recover":true}`, id)))
		done <- err
	}()
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(run("display-message", "-p", "-t", pane, "#{pane_start_command}"), "agent-launcher.sh") {
		if time.Now().After(deadline) {
			t.Fatal("manual recovery did not launch")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, err := sendToSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"text":"sent while resuming"}`, id))); err != nil {
		t.Fatalf("a send during the manual resume should wait and deliver: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("manual resume: %v", err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for strings.Count(run("capture-pane", "-p", "-t", pane), "sent while resuming") < 2 {
		if time.Now().After(deadline) {
			t.Fatalf("message never reached the agent:\n%s", run("capture-pane", "-p", "-t", pane))
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// 切换会话 from a dormant session wakes its agent first, so the switch checks
// the target against a live source pane instead of refusing the shell.
func TestSwitchFromDormantSessionResumesSourceFirst(t *testing.T) {
	const id = "77777777-9999-aaaa-bbbb-cccccccccccc"
	agent := fakeAgentBin(t, "claude", "cat")
	socket, pane, run := dormantSendFixture(t, id, func(string) string {
		return fmt.Sprintf("[[ \"$WEZDECK_RESUME_SESSION_ID\" == %q && \"$1\" == claude ]] || exit 1\nsleep 0.3\nprintf 'Claude ready\\n'\nexec %q\n", id, agent)
	})
	const target = "66666666-9999-aaaa-bbbb-cccccccccccc"
	_, err := switchConversation(json.RawMessage(fmt.Sprintf(`{"id":%q,"target":%q}`, id, target)))
	if err == nil || strings.Contains(err.Error(), "source pane is unavailable") || strings.Contains(err.Error(), "could not be resumed") {
		t.Fatalf("the dormant source should resume and only the unknown target be refused, got %v", err)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_dormant"); got != "" {
		t.Fatalf("resumed pane must drop the dormant marker, got %q", got)
	}
	if !paneHasAgentProcess(socket, pane) {
		t.Fatal("the agent must run in the source pane")
	}
}

// A reboot renumbers panes and the prune archives the entry under its old %N.
// The pinned dormant shell must stay listed and resumable, with the archived
// row and after that row expired; a closed session stays gone.
func TestDormantPinWithoutLiveEntryStaysResumable(t *testing.T) {
	const id = "77777777-1111-2222-3333-aaaaaaaaaaaa"
	socket, pane, _ := dormantSendFixture(t, id, func(string) string { return "exit 1\n" })
	path := os.Getenv("WEZDECK_ATTENTION_FILE")
	now := time.Now().UnixMilli()
	for name, doc := range map[string]string{
		"archived": fmt.Sprintf(`{"entries":{},"recent":[{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":"%%9999","last_status":"done","live_ts":%d,"archived_ts":%d}]}`,
			id, socket, now-60000, now),
		// keeps the socket known without a row for this session
		"expired": fmt.Sprintf(`{"entries":{},"recent":[{"session_id":"other","tmux_socket":%q,"tmux_session":"work","tmux_pane":"%%9998","archived_ts":%d}]}`,
			socket, now),
	} {
		t.Run(name, func(t *testing.T) {
			if err := os.WriteFile(path, []byte(doc), 0600); err != nil {
				t.Fatal(err)
			}
			live, err := liveSessions()
			if err != nil || live[id].TmuxPane != pane {
				t.Fatalf("sleeping session should follow its pin to %s: %#v %v", pane, live[id], err)
			}
			result, err := sessionDetail(json.RawMessage(fmt.Sprintf(`{"id":%q}`, id)))
			if err != nil {
				t.Fatal(err)
			}
			if d := result.(map[string]any); d["can_recover"] != true || d["dormant"] != true {
				t.Fatalf("detail must accept a message, got %#v", d)
			}
			if !resumablePaneFor(id) {
				t.Fatal("a send must be able to resume the session")
			}
			active, recent, err := attention.Read()
			if err != nil {
				t.Fatal(err)
			}
			out := map[string]attention.Entry{}
			_, snap, _ := liveSessionsWithContext(active, recent)
			addDormantPins(out, map[string]bool{}, recent, snap, map[string]bool{id: true})
			if len(out) != 0 {
				t.Fatalf("a closed session must stay gone: %#v", out)
			}
		})
	}
}

// The default tmux server is snapshotted under two names, and a stale entry
// of another session may still hold the renumbered %N. Neither may make a
// sleeping session flicker in and out of the list.
func TestDormantPinIsStableAcrossSocketNamesAndStaleOccupant(t *testing.T) {
	const id = "88888888-1111-2222-3333-aaaaaaaaaaaa"
	const socket = "/tmp/tmux-1000/default"
	p := tmuxPaneSnap{id: "%39", session: "work", cmd: "zsh", agentSessionID: id, dormant: true}
	snap := map[string]tmuxPaneSnap{"|%39": p, socket + "|%39": p}
	for range 50 {
		out := map[string]attention.Entry{"stale": {SessionID: "stale", TmuxSocket: socket, TmuxSession: "other", TmuxPane: "%39"}}
		addDormantPins(out, map[string]bool{socket + "|%39": true}, nil, snap, nil)
		if e := out[id]; e.TmuxPane != "%39" || e.TmuxSocket != socket {
			t.Fatalf("pin must win with the named socket: %#v", e)
		}
	}
}
