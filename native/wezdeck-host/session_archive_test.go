package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func TestArchivedCodexSessionWithNoAgentPane(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_SESSION_PINS", filepath.Join(dir, "session-pins.json"))
	t.Setenv("WEZDECK_SESSION_ANNOTATIONS", filepath.Join(dir, "session-annotations.json"))
	t.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(dir, "sessions.json"))
	state := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	transcripts := filepath.Join(dir, ".codex", "sessions", "2026", "11", "26")
	if err := os.MkdirAll(transcripts, 0700); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"tracked", "untracked"} {
		content := fmt.Sprintf(`{"type":"session_meta","payload":{"cwd":%q}}`, dir) + "\n" +
			`{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"text":"done"}]}}` + "\n"
		if err := os.WriteFile(filepath.Join(transcripts, "rollout-2026-11-26T09-49-10-"+id+".jsonl"), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	setArchiveTime := func(at time.Time) {
		t.Helper()
		stateJSON, err := json.Marshal(map[string]any{"recent": []map[string]any{
			{"session_id": "tracked", "last_status": "done", "archived_ts": at.UnixMilli(),
				"tmux_socket": filepath.Join(dir, "missing"), "tmux_pane": "%0", "agent_name": "codex"},
		}})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(state, stateJSON, 0600); err != nil {
			t.Fatal(err)
		}
	}
	setArchiveTime(time.Now())
	args := json.RawMessage(`{"id":"tracked"}`)
	reply := dispatch(request{Version: 2, Domain: "remote", Action: "session", Payload: args})
	if !reply.OK {
		t.Fatalf("local session read: %s", reply.Error)
	}
	detail := reply.Result.(map[string]any)
	if detail["read_only"] != true || detail["focus"] != nil || detail["screen"] != nil {
		t.Fatalf("expected transcript-only detail, got %#v", detail)
	}
	messages := detail["messages"].([]chatMessage)
	if len(messages) != 1 || messages[0].Text != "done" {
		t.Fatalf("unexpected chat: %#v", messages)
	}
	list, err := listSessionsFor(true)
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != "tracked" {
		t.Fatalf("expected recently finished session in list, got %#v", cards)
	}
	if _, err := guardSession("tracked"); err == nil {
		t.Fatal("archive must not accept writes")
	}
	if _, err := sessionDetail(args); err == nil {
		t.Fatal("remote reads must not open the local archive")
	}
	if remoteList, err := listSessions(); err != nil || len(remoteList.(map[string]any)["sessions"].([]sessionCard)) != 0 {
		t.Fatalf("remote list must exclude the local archive: %#v %v", remoteList, err)
	}
	untracked := dispatch(request{Version: 2, Domain: "remote", Action: "session", Payload: json.RawMessage(`{"id":"untracked"}`)})
	if untracked.OK {
		t.Fatal("a transcript alone must not grant access")
	}
	setArchiveTime(time.Now().Add(-4 * time.Minute))
	list, err = listSessionsFor(true)
	if err != nil || len(list.(map[string]any)["sessions"].([]sessionCard)) != 0 {
		t.Fatalf("old archive must leave the list: %#v %v", list, err)
	}
	// a pin saved before pinning was removed keeps the archive listed
	if _, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		sessionForAgent(s, "tracked", now).PinnedAt = now
		return true
	}); err != nil {
		t.Fatal(err)
	}
	list, err = listSessionsFor(true)
	if err != nil {
		t.Fatal(err)
	}
	kept := list.(map[string]any)["sessions"].([]sessionCard)
	if len(kept) != 1 || kept[0].ID != "tracked" {
		t.Fatalf("an old pin must keep the archive listed: %#v", kept)
	}
	if _, err := updateSessionAnnotation("tracked", func(value *sessionAnnotation) {
		value.Tags, value.FollowUp = []string{"待跟进"}, "下周复查"
	}); err != nil {
		t.Fatal(err)
	}
	list, err = listSessionsFor(true)
	if err != nil {
		t.Fatal(err)
	}
	saved := list.(map[string]any)["sessions"].([]sessionCard)
	if len(saved) != 1 || saved[0].ID != "tracked" || saved[0].FollowUp != "下周复查" || len(saved[0].Tags) != 1 {
		t.Fatalf("annotated archive missing from list: %#v", saved)
	}
	if _, err := sessionDetail(args); err != nil {
		t.Fatalf("annotated archive detail: %v", err)
	}
	if reply := dispatch(request{Version: 2, Domain: "remote", Action: "session", Payload: args}); !reply.OK {
		t.Fatalf("direct read of old archive: %s", reply.Error)
	}
	result, err := deleteGroupedSession(json.RawMessage(`{"id":"tracked","confirm":true}`))
	if err != nil || result.(map[string]any)["worktree_outcome"] != "archive_only" {
		t.Fatalf("archive saved history: %v, %v", result, err)
	}
	list, err = listSessionsFor(true)
	if err != nil || len(list.(map[string]any)["sessions"].([]sessionCard)) != 0 {
		t.Fatalf("archived saved history still listed: %#v %v", list, err)
	}
}

func TestRestoredShellKeepsClaudeTranscriptReadOnly(t *testing.T) {
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "rename-window", "-t", pane, "web-cmdb-primary").CombinedOutput(); err != nil {
		t.Fatalf("rename window: %v: %s", err, out)
	}
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", dir,
		"bash --noprofile --norc -i").CombinedOutput(); err != nil {
		t.Fatalf("respawn shell: %v: %s", err, out)
	}
	project := filepath.Join(dir, ".claude", "projects", "-fixture")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	id := "archived-claude"
	content := fmt.Sprintf("{\"type\":\"user\",\"cwd\":%q,\"message\":{\"role\":\"user\",\"content\":\"hello\"}}\n", dir)
	if err := os.WriteFile(filepath.Join(project, id+".jsonl"), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	doc := fmt.Sprintf(`{"entries":{},"recent":[{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_window_name":"web-cmdb-primary","tmux_pane":"%%999","last_status":"done","archived_ts":%d,"agent_name":"claude"}]}`, id, socket, time.Now().UnixMilli())
	if err := os.WriteFile(attention, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != id || cards[0].Cwd != dir || cards[0].TmuxPane != "" {
		t.Fatalf("restored shell history should be one read-only card: %+v", cards)
	}
	detail, err := sessionDetail(json.RawMessage(`{"id":"archived-claude"}`))
	if err != nil || detail.(map[string]any)["read_only"] != true {
		t.Fatalf("restored shell transcript should be readable but not writable: %v, %v", detail, err)
	}
	activeDoc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_window_name":"web-cmdb-primary","tmux_pane":%q,"status":"running","ts":1234,"agent_name":"claude"}},"recent":[]}`, id, id, socket, pane)
	if err := os.WriteFile(attention, []byte(activeDoc), 0600); err != nil {
		t.Fatal(err)
	}
	list, err = listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards = list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != id || cards[0].Status != "idle" || cards[0].TmuxPane != "" {
		t.Fatalf("stale live shell must be a read-only card: %+v", cards)
	}
	detail, err = sessionDetail(json.RawMessage(`{"id":"archived-claude"}`))
	if err != nil || detail.(map[string]any)["read_only"] != true {
		t.Fatalf("stale live shell detail must be read-only: %v, %v", detail, err)
	}
	if _, err := guardSession(id); err == nil {
		t.Fatal("stale Claude shell accepted a message")
	}
}

func TestTrackedCodexDetailFollowsPaneAvailability(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux unavailable")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	state := filepath.Join(dir, "attention.json")
	t.Setenv("WEZDECK_ATTENTION_FILE", state)
	socket := filepath.Join(dir, "sock")
	run := func(args ...string) string {
		t.Helper()
		out, err := tmux.Command(socket, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	bin, err := exec.LookPath("cat")
	if err != nil {
		t.Fatal(err)
	}
	codex := filepath.Join(dir, "codex")
	if err := os.Symlink(bin, codex); err != nil {
		t.Fatal(err)
	}
	pane := run("new-session", "-d", "-P", "-F", "#{pane_id}", "exec "+codex)
	t.Cleanup(func() { _ = tmux.Command(socket, "kill-server").Run() })
	transcripts := filepath.Join(dir, ".codex", "sessions", "2026", "11", "26")
	if err := os.MkdirAll(transcripts, 0700); err != nil {
		t.Fatal(err)
	}
	const id = "codex-tracked"
	recordedCwd := filepath.Join(dir, "recorded-checkout")
	content := fmt.Sprintf(`{"type":"session_meta","payload":{"cwd":%q}}`, recordedCwd) + "\n" +
		`{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"text":"done"}]}}` + "\n"
	if err := os.WriteFile(filepath.Join(transcripts, "rollout-2026-11-26T09-49-10-"+id+".jsonl"), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	doc, err := json.Marshal(map[string]any{"entries": map[string]any{id: map[string]any{
		"session_id": id, "status": "waiting", "waiting_kind": "permission_prompt",
		"agent_name": "codex", "tmux_pane": pane, "tmux_socket": socket,
		"tmux_session": run("display-message", "-p", "-t", pane, "#{session_name}"),
		"ts":           time.Now().UnixMilli(),
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(state, doc, 0600); err != nil {
		t.Fatal(err)
	}
	check := func(readOnly bool) {
		t.Helper()
		result, err := sessionDetail(json.RawMessage(`{"id":"codex-tracked"}`))
		if err != nil {
			t.Fatal(err)
		}
		detail := result.(map[string]any)
		if (detail["read_only"] == true) != readOnly || detail["total"] != 1 {
			t.Fatalf("want read_only=%t and transcript, got %#v", readOnly, detail)
		}
		if readOnly && (detail["status"] != "idle" || detail["waiting_kind"] != "" || detail["focus"] != nil || detail["screen"] != nil) {
			t.Fatalf("expected read-only history, got %#v", detail)
		}
		if readOnly {
			locationCwd := ""
			for _, group := range detail["meta"].([]metaGroup) {
				if group.Name == "location" {
					for _, row := range group.Rows {
						if row.Key == "cwd" {
							locationCwd = row.Value
						}
					}
				}
			}
			if locationCwd != recordedCwd {
				t.Fatalf("read-only detail should use transcript cwd, got %q", locationCwd)
			}
		}
		list, err := listSessions()
		if err != nil {
			t.Fatal(err)
		}
		cards := list.(map[string]any)["sessions"].([]sessionCard)
		if len(cards) != 1 || cards[0].ID != id || cards[0].Status != detail["status"] || cards[0].WaitingKind != detail["waiting_kind"] {
			t.Fatalf("list and detail must agree on status, got %+v", cards)
		}
		if readOnly && cards[0].Cwd != recordedCwd {
			t.Fatalf("read-only list should use transcript cwd, got %q", cards[0].Cwd)
		}
	}
	check(false)
	run("respawn-pane", "-k", "-t", pane, "exec "+bin)
	check(true)
	var aged map[string]any
	if err := json.Unmarshal(doc, &aged); err != nil {
		t.Fatal(err)
	}
	aged["entries"].(map[string]any)[id].(map[string]any)["ts"] = time.Now().Add(-4 * time.Minute).UnixMilli()
	oldDoc, err := json.Marshal(aged)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(state, oldDoc, 0600); err != nil {
		t.Fatal(err)
	}
	oldList, err := listSessionsFor(true)
	if err != nil || len(oldList.(map[string]any)["sessions"].([]sessionCard)) != 0 {
		t.Fatalf("stale Codex pane must leave current list after grace: %v, %v", oldList, err)
	}
	if _, err := sessionDetailFor(json.RawMessage(`{"id":"codex-tracked"}`), true); err != nil {
		t.Fatalf("stale conversation URL must remain readable: %v", err)
	}
	if err := os.WriteFile(state, doc, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := guardSession(id); err == nil {
		t.Fatal("unavailable Codex must reject writes")
	}
	run("respawn-pane", "-k", "-t", pane, "exec bash --noprofile --norc -i")
	recoverArgs := json.RawMessage(`{"id":"codex-tracked","recover":true}`)
	if _, err := restartSession(recoverArgs); err == nil {
		t.Fatal("an unpinned shell must not be replaced")
	}
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	result, err := sessionDetail(json.RawMessage(`{"id":"codex-tracked"}`))
	if err != nil || result.(map[string]any)["can_recover"] != true {
		t.Fatalf("pinned shell should offer recovery: %v %v", result, err)
	}
	t.Setenv("WEZDECK_REPO", dir)
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runtimeDir, "primary-pane-wrapper.sh"), []byte("exec \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	launcher := fmt.Sprintf("[[ \"$WEZDECK_RESUME_SESSION_ID\" == %q && \"$1\" == codex ]] || exit 1\nsleep 0.4\nprintf 'Codex ready\\n'\nexec %q\n", id, codex)
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := restartSession(recoverArgs)
		done <- err
	}()
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(run("display-message", "-p", "-t", pane, "#{pane_start_command}"), "agent-launcher.sh") {
		if time.Now().After(deadline) {
			t.Fatal("recovery did not launch")
		}
		time.Sleep(20 * time.Millisecond)
	}
	// a concurrent recovery waits for the one in flight and reports its
	// result (a dormant session opened while a send resumes it) without
	// replacing the launching pane
	launching := run("display-message", "-p", "-t", pane, "#{pane_pid}")
	res, err := restartSession(recoverArgs)
	if err != nil || res.(map[string]any)["already_running"] != true {
		t.Fatalf("concurrent recovery should report the one in flight: %#v %v", res, err)
	}
	if got := run("display-message", "-p", "-t", pane, "#{pane_pid}"); got != launching {
		t.Fatalf("concurrent recovery must not replace the launching pane: %s → %s", launching, got)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	check(false)
	run("send-keys", "-t", pane, "This conversation is open in another app", "Enter")
	if _, err := guardSession(id); err == nil || !strings.Contains(err.Error(), "open in another app") {
		t.Fatalf("locked Codex TUI must reject web writes, got %v", err)
	}
	if _, err := restartSession(recoverArgs); err == nil {
		t.Fatal("recovery must not replace a running Codex")
	}
}

func TestRecoverCodexRejectsProcessThatExitsBeforeTUIReady(t *testing.T) {
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	const id = "11111111-2222-3333-4444-555555555555"
	doc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"status":"idle","ts":%d,"agent_name":"codex"}}}`, id, id, socket, pane, time.Now().UnixMilli())
	if err := os.WriteFile(attention, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) {
		t.Helper()
		if out, err := tmux.Command(socket, args...).CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
	}
	run("respawn-pane", "-k", "-t", pane, "exec bash --noprofile --norc -i")
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	transcripts := filepath.Join(dir, ".codex", "sessions", "2026", "11", "26")
	if err := os.MkdirAll(transcripts, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(transcripts, "rollout-2026-11-26T09-49-10-"+id+".jsonl"), []byte(`{"type":"session_meta"}`+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", dir)
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runtimeDir, "primary-pane-wrapper.sh"), []byte("\"$@\"\nexec bash --noprofile --norc -i\n"), 0700); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "codex")
	if err := os.Symlink("/usr/bin/sleep", bin); err != nil {
		t.Fatal(err)
	}
	launcher := fmt.Sprintf("sleep 0.3\nprintf 'Codex ready\\n'\nexec %q 0.4\n", bin)
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	recoverArgs := json.RawMessage(fmt.Sprintf(`{"id":%q,"recover":true}`, id))
	if _, err := restartSession(recoverArgs); err == nil {
		t.Fatal("a launcher that exits before painting a Codex TUI must not report ready")
	}
	launcher = fmt.Sprintf("printf 'This conversation is open in\\nanother app\\n'\nexec %q 20\n", bin)
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := restartSession(recoverArgs); err == nil {
		t.Fatal("a Codex lock screen must not report ready")
	}
}

// A fresh Codex start in a saved session's pane is the next chat of that
// session (docs/session-identity.md): its saved state (a tag) stays on the
// session, which lists its current chat, and the earlier chat stays
// readable by name.
func TestFreshCodexKeepsSavedStateOnSession(t *testing.T) {
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_SESSION_PINS", filepath.Join(dir, "pins.json"))
	t.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(dir, "sessions.json"))
	const old = "pinned-codex"
	const pending = "pending-fresh-codex"
	const real = "first-prompt-codex"
	transcripts := filepath.Join(dir, ".codex", "sessions", "2026", "11", "26")
	if err := os.MkdirAll(transcripts, 0700); err != nil {
		t.Fatal(err)
	}
	content := fmt.Sprintf("{\"type\":\"session_meta\",\"payload\":{\"cwd\":%q}}\n", dir)
	if err := os.WriteFile(filepath.Join(transcripts, "rollout-2026-11-26T09-49-10-"+old+".jsonl"), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := updateSessionAnnotation(old, func(v *sessionAnnotation) { v.Tags = []string{"saved"} }); err != nil {
		t.Fatal(err)
	}
	// Start with a managed launcher before the Codex process appears.
	launcher := filepath.Join(dir, "agent-launcher.sh")
	if err := os.WriteFile(launcher, []byte("sleep 60\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"set-window-option", "-t", pane, "@wezterm_window_agent_profile", "codex"},
		{"respawn-pane", "-k", "-t", pane, "exec bash " + launcher},
	} {
		if out, err := tmux.Command(socket, args...).CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
	}
	writeState := func(entries string) {
		t.Helper()
		doc := fmt.Sprintf(`{"entries":%s,"recent":[{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"last_status":"done","archived_ts":%d,"agent_name":"codex","cleared_to":%q}]}`, entries, old, socket, pane, time.Now().UnixMilli(), pending)
		if err := os.WriteFile(attention, []byte(doc), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeState("{}")
	deadline := time.Now().Add(2 * time.Second)
	for {
		snap := snapshotTmuxPanes(map[string]bool{socket: true})[socket+"|"+pane]
		if paneHasLauncherProcessSnap(snap) && snap.profile == "codex" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("launcher did not start: %+v", snap)
		}
		time.Sleep(10 * time.Millisecond)
	}
	assertList := func(want string) {
		t.Helper()
		list, err := listSessions()
		if err != nil {
			t.Fatal(err)
		}
		cards := map[string]sessionCard{}
		for _, card := range list.(map[string]any)["sessions"].([]sessionCard) {
			cards[card.ID] = card
		}
		if _, listed := cards[old]; listed || cards[want].TmuxPane != pane || len(cards[want].Tags) != 1 ||
			cards[want].WDSession == "" {
			t.Fatalf("expected the saved session on its current chat %s: %#v", want, cards)
		}
	}
	assertList(pending)
	detail, err := sessionDetail(json.RawMessage(`{"id":"` + pending + `"}`))
	if err != nil || detail.(map[string]any)["restart_pending"] != true {
		t.Fatalf("pending startup detail: %v, %v", detail, err)
	}
	if _, err := guardSession(pending); err == nil {
		t.Fatal("pending session must not accept writes during managed startup")
	}
	codex := filepath.Join(dir, "pane-bin", "codex")
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(sleep, codex); err != nil {
		t.Fatal(err)
	}
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "exec "+codex+" 60").CombinedOutput(); err != nil {
		t.Fatalf("respawn Codex: %v: %s", err, out)
	}
	deadline = time.Now().Add(2 * time.Second)
	for snapshotTmuxPanes(map[string]bool{socket: true})[socket+"|"+pane].cmd != "codex" {
		if time.Now().After(deadline) {
			t.Fatal("Codex fixture did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	writeState(fmt.Sprintf(`{%q:{"session_id":%q,"tmux_socket":%q,"tmux_pane":%q,"agent_name":"codex","status":"running"}}`, real, real, socket, pane))
	assertList(real)
	detail, err = sessionDetail(json.RawMessage(`{"id":"` + pending + `"}`))
	if err != nil || detail.(map[string]any)["replaced_by"] != real {
		t.Fatalf("pending should follow first prompt: %v, %v", detail, err)
	}
	sid := currentSessionStore().ByAgent[real]
	if sid == "" || currentSessionStore().ByAgent[old] != sid {
		t.Fatalf("old and new chats should share one session: %v", currentSessionStore().ByAgent)
	}
	// as the RPC boundary does for the Web (serve.go / readRPC)
	detail, err = sessionDetail(resolveWDSessionArgs(json.RawMessage(`{"id":"` + sid + `"}`)))
	if err != nil || detail.(map[string]any)["id"] != real || detail.(map[string]any)["wd_session"] != sid {
		t.Fatalf("session id should open the current chat: %v, %v", detail, err)
	}
	if chats, _ := detail.(map[string]any)["chats"].([]map[string]any); len(chats) != 2 || chats[1]["current"] != true {
		t.Fatalf("chats: %v", detail.(map[string]any)["chats"])
	}
	earlier := resolveWDSessionArgs(json.RawMessage(`{"id":"` + sid + `","chat":"` + old + `"}`))
	detail, err = sessionDetail(earlier)
	if err != nil || detail.(map[string]any)["read_only"] != true || detail.(map[string]any)["id"] != old {
		t.Fatalf("earlier chat should open read-only: %v, %v", detail, err)
	}
	if _, err := guardSession(old); err == nil {
		t.Fatal("an earlier chat must not accept writes to the pane")
	}
	if err := os.WriteFile(attention, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	detail, err = sessionDetail(earlier)
	if err != nil || detail.(map[string]any)["read_only"] != true {
		t.Fatalf("earlier chat after attention history expires: %v, %v", detail, err)
	}
}
