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

func TestSessionRelayRecordRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session-relays.json")
	t.Setenv("WEZDECK_SESSION_RELAYS_FILE", path)
	doc, err := readSessionRelays()
	if err != nil || len(doc.Relays) != 0 {
		t.Fatalf("empty relay state: %+v, %v", doc, err)
	}
	doc.Relays["source"] = sessionRelayRecord{Target: "successor", Socket: "/tmp/tmux-1/default", Pane: "%9", Profile: "codex", Cwd: "/repo"}
	if err := writeSessionRelays(doc); err != nil {
		t.Fatal(err)
	}
	got, err := readSessionRelays()
	if err != nil || got.Relays["source"] != doc.Relays["source"] {
		t.Fatalf("relay state lost: %+v, %v", got, err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("relay state must be private: %v, %v", info, err)
	}
	if err := os.WriteFile(path, []byte("{broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readSessionRelays(); err == nil || !strings.Contains(err.Error(), "invalid") {
		t.Fatalf("corrupt relay state was accepted: %v", err)
	}
}

func TestSessionCLIRejectsInvalidArgument(t *testing.T) {
	for _, args := range [][]string{nil, {"relay"}, {"relay", "a b"}, {"resume", "id"}} {
		if err := runSessionCLI(args); err == nil {
			t.Fatalf("accepted args: %v", args)
		}
	}
}

func TestSessionCLIRelayAttachesLiveConversation(t *testing.T) {
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WSL_DISTRO_NAME", "")
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", filepath.Join(dir, "catalog.json"))
	t.Setenv("WEZDECK_SESSION_RELAYS_FILE", filepath.Join(dir, "relays.json"))
	repo := filepath.Join(dir, "repo")
	catalogTestRepo(t, repo)
	const id = "11111111-2222-4333-8444-555555555555"
	path := filepath.Join(dir, ".claude", "projects", nonAlnum.ReplaceAllString(repo, "-"), id+".jsonl")
	writeHistoryFixture(t, path, `{"type":"user","cwd":"`+repo+`","message":{"content":"继续任务"}}`+"\n")
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", repo,
		filepath.Join(dir, "pane-bin", "claude")+" 600").CombinedOutput(); err != nil {
		t.Fatalf("move agent pane: %v: %s", err, out)
	}
	if err := tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude").Run(); err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{id: map[string]any{
		"session_id": id, "status": "done", "ts": 100, "tmux_socket": socket,
		"tmux_session": "work", "tmux_pane": pane, "agent_name": "claude"}}})
	if err := os.WriteFile(attention, doc, 0600); err != nil {
		t.Fatal(err)
	}
	gotSocket, gotPane, target, err := sessionCLIRelay(id)
	if err != nil || gotSocket != socket || gotPane != pane || target != id {
		t.Fatalf("live relay: socket=%q pane=%q target=%q err=%v", gotSocket, gotPane, target, err)
	}
	if _, err := os.Stat(sessionRelaysPath()); !os.IsNotExist(err) {
		t.Fatalf("live attach created a relay record: %v", err)
	}
	if out, err := exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output(); err != nil || strings.TrimSpace(string(out)) != pane {
		t.Fatalf("live attach created another pane: %v: %q", err, out)
	}
}

// The Web copies the relay command with the WezDeck session id, which is
// its first chat. After /new the pane runs a later chat: the relay must
// attach it, as Web `o` does, instead of starting a second Agent from the
// first chat's transcript.
func TestSessionCLIRelayResolvesSessionToCurrentChat(t *testing.T) {
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WSL_DISTRO_NAME", "")
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", filepath.Join(dir, "catalog.json"))
	t.Setenv("WEZDECK_SESSION_RELAYS_FILE", filepath.Join(dir, "relays.json"))
	t.Setenv("WEZDECK_SESSIONS_FILE", filepath.Join(dir, "sessions.json"))
	// Attaching must not start anything: a stub launcher records a call
	// instead of starting a real agent when the resolution regresses.
	launched := filepath.Join(dir, "launched")
	launcher := filepath.Join(dir, "launcher")
	if err := os.WriteFile(launcher, []byte("#!/usr/bin/env bash\ntouch "+launched+"\nexit 1\n"), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_SESSION_RELAY_LAUNCHER", launcher)
	repo := filepath.Join(dir, "repo")
	catalogTestRepo(t, repo)
	const first = "11111111-2222-4333-8444-555555555555"
	const current = "66666666-7777-4888-9999-aaaaaaaaaaaa"
	for _, id := range []string{first, current} {
		path := filepath.Join(dir, ".claude", "projects", nonAlnum.ReplaceAllString(repo, "-"), id+".jsonl")
		writeHistoryFixture(t, path, `{"type":"user","cwd":"`+repo+`","message":{"content":"继续任务"}}`+"\n")
	}
	if out, err := tmux.Command(socket, "respawn-pane", "-k", "-t", pane, "-c", repo,
		filepath.Join(dir, "pane-bin", "claude")+" 600").CombinedOutput(); err != nil {
		t.Fatalf("move agent pane: %v: %s", err, out)
	}
	if err := tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude").Run(); err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{current: map[string]any{
		"session_id": current, "status": "done", "ts": 100, "tmux_socket": socket,
		"tmux_session": "work", "tmux_pane": pane, "agent_name": "claude"}}})
	if err := os.WriteFile(attention, doc, 0600); err != nil {
		t.Fatal(err)
	}
	store, _ := json.Marshal(map[string]any{"version": sessionStoreVersion, "legacy_imported": true,
		"sessions": map[string]any{first: map[string]any{"id": first, "worktree": repo,
			"pane":  map[string]any{"socket": socket, "pane": pane},
			"chats": []map[string]any{{"agent_id": first, "reason": "start"}, {"agent_id": current, "reason": "clear"}}}},
		"by_agent": map[string]string{first: first, current: first}})
	if err := os.WriteFile(filepath.Join(dir, "sessions.json"), store, 0600); err != nil {
		t.Fatal(err)
	}
	gotSocket, gotPane, target, err := sessionCLIRelay(first)
	if err != nil || gotSocket != socket || gotPane != pane || target != current {
		t.Fatalf("session relay: socket=%q pane=%q target=%q err=%v", gotSocket, gotPane, target, err)
	}
	if _, err := os.Stat(launched); !os.IsNotExist(err) {
		t.Fatalf("attaching the current chat started an agent: %v", err)
	}
	if _, err := os.Stat(sessionRelaysPath()); !os.IsNotExist(err) {
		t.Fatalf("attaching the current chat created a relay record: %v", err)
	}
	if out, err := exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output(); err != nil || strings.TrimSpace(string(out)) != pane {
		t.Fatalf("attaching the current chat created another pane: %v: %q", err, out)
	}
}

func TestSessionCLIRelayCreatesOneSuccessor(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux missing")
	}
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("WSL_DISTRO_NAME", "")
	t.Setenv("XDG_STATE_HOME", filepath.Join(dir, "state"))
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	t.Setenv("WEZDECK_SESSION_CATALOG_FILE", filepath.Join(dir, "catalog.json"))
	t.Setenv("WEZDECK_SESSION_RELAYS_FILE", filepath.Join(dir, "relays.json"))
	socket := filepath.Join("/tmp", "wd-relay-"+newDiagID())
	t.Setenv("WEZDECK_TMUX_SOCKET", socket)
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", socket, "kill-server").Run() })
	repoRoot, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", repoRoot)
	repo := filepath.Join(dir, "repo")
	catalogTestRepo(t, repo)
	const source = "11111111-2222-4333-8444-555555555555"
	const successor = "22222222-3333-4444-8555-666666666666"
	path := filepath.Join(dir, ".claude", "projects", nonAlnum.ReplaceAllString(repo, "-"), source+".jsonl")
	writeHistoryFixture(t, path, `{"type":"user","cwd":"`+repo+`","message":{"content":"完成原任务"}}`+"\n")
	if err := os.WriteFile(os.Getenv("WEZDECK_ATTENTION_FILE"), []byte(`{"entries":{}}`), 0600); err != nil {
		t.Fatal(err)
	}
	fake := filepath.Join(dir, "claude")
	cat, err := exec.LookPath("cat")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(cat, fake); err != nil {
		t.Fatal(err)
	}
	launcher := filepath.Join(dir, "launcher")
	if err := os.WriteFile(launcher, []byte("#!/usr/bin/env bash\necho Ready\nexec "+fake+"\n"), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_SESSION_RELAY_LAUNCHER", launcher)
	ready := make(chan error, 1)
	go func() {
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			out, err := tmux.Command(socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
			if err == nil && strings.TrimSpace(string(out)) != "" {
				pane := strings.TrimSpace(string(out))
				time.Sleep(time.Second)
				if err := tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_agent_session_id", successor).Run(); err != nil {
					ready <- err
					return
				}
				newPath := filepath.Join(filepath.Dir(path), successor+".jsonl")
				if err := os.WriteFile(newPath, []byte(`{"type":"user","cwd":"`+repo+`","message":{"content":"接力"}}`+"\n"), 0600); err != nil {
					ready <- err
					return
				}
				doc, _ := json.Marshal(map[string]any{"entries": map[string]any{successor: map[string]any{
					"session_id": successor, "tmux_socket": socket, "tmux_pane": pane, "status": "running"}}})
				ready <- os.WriteFile(os.Getenv("WEZDECK_ATTENTION_FILE"), doc, 0600)
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		ready <- os.ErrDeadlineExceeded
	}()
	gotSocket, pane, target, err := sessionCLIRelay(source)
	if err != nil || gotSocket != socket || target != successor {
		t.Fatalf("cold relay: socket=%q pane=%q target=%q err=%v", gotSocket, pane, target, err)
	}
	if err := <-ready; err != nil {
		t.Fatal(err)
	}
	records, err := readSessionRelays()
	if err != nil || records.Relays[source].Target != successor {
		t.Fatalf("relay mapping missing: %+v, %v", records, err)
	}
	gotSocket, gotPane, target, err := sessionCLIRelay(source)
	if err != nil || gotSocket != socket || gotPane != pane || target != successor {
		t.Fatalf("repeat relay created another target: %q %q %q %v", gotSocket, gotPane, target, err)
	}
	out, err := tmux.Command(socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if err != nil || strings.TrimSpace(string(out)) != pane {
		t.Fatalf("repeat relay created another pane: %v: %q", err, out)
	}
}

// Outside tmux the relay opens the pane in the selected terminal app, as Web
// `o` does, and returns without waiting for that window.
func TestSessionCLIOpenTerminalStartsDetached(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, "args")
	app := filepath.Join(dir, "terminal-app")
	if err := os.WriteFile(app, []byte("#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >"+marker+"\nsleep 30\n"), 0755); err != nil {
		t.Fatal(err)
	}
	describe := filepath.Join(dir, "wezdeck-terminal")
	script := "#!/usr/bin/env bash\n[[ \"$1\" == --describe-launch && \"$2\" == %9 && \"$3\" == /tmp/sock ]] || exit 3\n" +
		"printf '{\"exe\":\"" + app + "\",\"args\":[\"attach-session\",\"-t\",\"%s\"]}' \"$2\"\n"
	if err := os.WriteFile(describe, []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_SESSION_TERMINAL", describe)
	started := time.Now()
	client, err := sessionCLIOpenTerminal("/tmp/sock", "%9")
	if err != nil || client != "terminal-app" {
		t.Fatalf("open: client=%q err=%v", client, err)
	}
	if time.Since(started) > 5*time.Second {
		t.Fatalf("waited for the terminal window: %v", time.Since(started))
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		got, _ := os.ReadFile(marker)
		if strings.TrimSpace(string(got)) == "attach-session -t %9" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("terminal app args: %q", got)
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Setenv("WEZDECK_SESSION_TERMINAL", filepath.Join(dir, "missing"))
	if _, err := sessionCLIOpenTerminal("/tmp/sock", "%9"); err == nil {
		t.Fatal("a missing launcher was reported as opened")
	}
}
