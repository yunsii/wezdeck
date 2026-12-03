package main

import (
	"encoding/json"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func writeHistoryFixture(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func codexHistoryFixture(t *testing.T, home, id, cwd string) string {
	t.Helper()
	path := filepath.Join(home, ".codex", "sessions", "2026", "11", "29",
		"rollout-2026-11-29T10-00-00-"+id+".jsonl")
	body, _ := json.Marshal(map[string]any{"type": "session_meta", "payload": map[string]any{"id": id, "cwd": cwd}})
	writeHistoryFixture(t, path, string(body)+"\n")
	return path
}

func TestHistoryForWorktreeKeepsAgentAndCheckoutBoundaries(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(home, "profile-settings"))
	cwd := filepath.Join(home, "repo")
	other := filepath.Join(home, "other")
	const codexID = "11111111-1111-4111-8111-111111111111"
	codexHistoryFixture(t, home, codexID, cwd)
	codexHistoryFixture(t, home, "22222222-2222-4222-8222-222222222222", other)
	subagentPath := filepath.Join(home, ".codex", "sessions", "2026", "11", "29",
		"rollout-2026-11-29T11-00-00-99999999-9999-4999-8999-999999999999.jsonl")
	writeHistoryFixture(t, subagentPath,
		`{"type":"session_meta","payload":{"id":"99999999-9999-4999-8999-999999999999","cwd":"`+cwd+`","source":{"subagent":{"other":"guardian"}}}}`+"\n")
	items := historyForWorktree(attention.Entry{SessionID: "codex-current", AgentName: "codex"}, cwd, "codex", nil, nil)
	if len(items) != 1 || items[0].ID != codexID || !items[0].CanSwitch {
		t.Fatalf("Codex history crossed checkout or subagent boundary: %+v", items)
	}

	project := nonAlnum.ReplaceAllString(cwd, "-")
	writeHistoryFixture(t, filepath.Join(home, ".claude", "projects", project, "base-old.jsonl"),
		`{"type":"user","message":{"content":"base"}}`+"\n")
	writeHistoryFixture(t, filepath.Join(home, ".config", "claude-profiles", "kimi-home", "projects", project, "kimi-old.jsonl"),
		`{"type":"user","message":{"content":"kimi"}}`+"\n")
	items = historyForWorktree(attention.Entry{SessionID: "kimi-current", AgentName: "claude"}, cwd, "claude_kimi", nil, nil)
	if len(items) != 1 || items[0].ID != "kimi-old" || items[0].Prompt != "kimi" {
		t.Fatalf("Claude profile histories mixed: %+v", items)
	}

	writeHistoryFixture(t, filepath.Join(home, ".grok", "sessions", url.PathEscape(cwd), "grok-old", "chat_history.jsonl"), "{}\n")
	items = historyForWorktree(attention.Entry{SessionID: "grok-current", AgentName: "grok"}, cwd, "grok", nil, nil)
	if len(items) != 1 || items[0].ID != "grok-old" {
		t.Fatalf("Grok history did not follow cwd directory: %+v", items)
	}

	const agyID = "33333333-3333-4333-8333-333333333333"
	writeHistoryFixture(t, filepath.Join(home, ".gemini", "antigravity-cli", "brain", agyID,
		".system_generated", "logs", "transcript_full.jsonl"), "{}\n")
	current := attention.Entry{SessionID: "agy-current", AgentName: "agy", TmuxSocket: "/tmp/fixture.sock", TmuxSession: "work", TmuxPane: "%1"}
	recent := []attention.Recent{{Entry: attention.Entry{SessionID: agyID, TmuxSocket: current.TmuxSocket,
		TmuxSession: current.TmuxSession, TmuxPane: current.TmuxPane, LastUserPrompt: "old task"}},
		{Entry: attention.Entry{SessionID: "other-agy", TmuxSocket: current.TmuxSocket,
			TmuxSession: current.TmuxSession, TmuxPane: "%2"}}}
	items = historyForWorktree(current, cwd, "agy", nil, recent)
	if len(items) != 1 || items[0].ID != agyID || items[0].Prompt != "old task" {
		t.Fatalf("Agy history accepted an unowned pane: %+v", items)
	}
	current.WindowName = "debug"
	items = historyForWorktree(current, cwd, "agy", nil, recent)
	if len(items) != 0 {
		t.Fatalf("Agy history reused a pane from another window: %+v", items)
	}
}

func TestSwitchConversationReplacesIdleSourceAfterTargetReady(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux unavailable")
	}
	home := t.TempDir()
	cwd := filepath.Join(home, "repo")
	if err := os.MkdirAll(cwd, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(home, "attention.json"))
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(home, "settings"))
	t.Setenv("WEZDECK_AGENT_SESSION_PINS_PATH", filepath.Join(home, "pins.json"))
	repo, _ := filepath.Abs("../..")
	t.Setenv("WEZDECK_REPO", repo)
	bin := filepath.Join(home, "bin", "codex")
	if err := os.MkdirAll(filepath.Dir(bin), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/bin/sh", bin); err != nil {
		t.Fatal(err)
	}
	launcher := filepath.Join(home, "launcher.sh")
	writeHistoryFixture(t, launcher, "#!/bin/sh\nexec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; cat'\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", launcher)
	socket := filepath.Join("/tmp", "wd-switch-"+newDiagID())
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", socket, "kill-server").Run() })
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "work", "-x", "100", "-y", "24",
		"-c", cwd, bin, "-c", "printf 'Ask Codex to do anything\\n'; cat").CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s: %v", out, err)
	}
	paneBytes, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "work", "#{pane_id}").Output()
	pane := strings.TrimSpace(string(paneBytes))
	_ = exec.Command("tmux", "-S", socket, "set-option", "-p", "-t", pane, "@wezterm_agent_profile", "codex").Run()
	const sourceID = "44444444-4444-4444-8444-444444444444"
	const targetID = "55555555-5555-4555-8555-555555555555"
	const otherID = "66666666-6666-4666-8666-666666666666"
	codexHistoryFixture(t, home, sourceID, cwd)
	codexHistoryFixture(t, home, targetID, cwd)
	codexHistoryFixture(t, home, otherID, filepath.Join(home, "other"))
	pin := exec.Command("bash", "-c", `source "$1"; agent_session_pin_pane "$2" "$3" codex "$4"`,
		"pin-source", filepath.Join(repo, "scripts", "runtime", "agent-session-resolve.sh"), pane, sourceID, cwd)
	pin.Env = append(os.Environ(), "TMUX="+socket+",0,0")
	if out, err := pin.CombinedOutput(); err != nil {
		t.Fatalf("pin source: %s: %v", out, err)
	}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{sourceID: map[string]any{
		"session_id": sourceID, "tmux_socket": socket, "tmux_session": "work", "tmux_pane": pane,
		"agent_name": "codex", "status": "done", "ts": time.Now().UnixMilli(),
	}}})
	if err := os.WriteFile(filepath.Join(home, "attention.json"), doc, 0o600); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	historyReply, historyErr := sessionHistory(json.RawMessage(`{"id":"` + sourceID + `"}`))
	if historyErr != nil {
		t.Fatalf("session.history: %v", historyErr)
	}
	history := historyReply.(map[string]any)["sessions"].([]historyItem)
	if len(history) != 1 || history[0].ID != targetID || !history[0].CanSwitch {
		t.Fatalf("history did not expose only the same-worktree target: %+v", history)
	}
	stale, _ := json.Marshal(map[string]any{"entries": map[string]any{sourceID: map[string]any{
		"session_id": sourceID, "tmux_socket": socket, "tmux_session": "work", "tmux_pane": pane,
		"agent_name": "claude", "status": "done", "ts": time.Now().UnixMilli(),
	}}})
	if err := os.WriteFile(filepath.Join(home, "attention.json"), stale, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + targetID + `"}`)); err == nil {
		t.Fatal("stale cross-agent pane owner was accepted")
	}
	if err := os.WriteFile(filepath.Join(home, "attention.json"), doc, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + otherID + `"}`)); err == nil {
		t.Fatal("cross-worktree target was accepted")
	}
	settings := filepath.Join(home, "settings", "codex.json")
	writeHistoryFixture(t, settings, `{"disabled":true}`)
	if _, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + targetID + `"}`)); err == nil {
		t.Fatal("disabled profile was allowed to launch archived history")
	}
	if err := os.Remove(settings); err != nil {
		t.Fatal(err)
	}
	bad := filepath.Join(home, "bad-launcher.sh")
	writeHistoryFixture(t, bad, "#!/bin/sh\nexit 1\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", bad)
	if _, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + targetID + `"}`)); err == nil {
		t.Fatal("failed launcher was accepted")
	}
	count, _ := exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if strings.TrimSpace(string(count)) != pane {
		t.Fatalf("failed resume changed source pane: %q", count)
	}
	lateLock := filepath.Join(home, "late-lock-launcher.sh")
	writeHistoryFixture(t, lateLock, "#!/bin/sh\nexec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; sleep 0.7; printf \"\\033[2J\\033[HThis conversation is open in another app\\n\"; cat'\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", lateLock)
	if _, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + targetID + `"}`)); err == nil {
		t.Fatal("late Codex lock screen was accepted as a ready conversation")
	}
	count, _ = exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if strings.TrimSpace(string(count)) != pane {
		t.Fatalf("late lock left a duplicate pane: %q", count)
	}
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", launcher)
	res, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + targetID + `"}`))
	if err != nil {
		t.Fatalf("switch: %v", err)
	}
	if res.(map[string]any)["session_id"] != targetID {
		t.Fatalf("wrong resumed session: %+v", res)
	}
	count, _ = exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if len(strings.Fields(string(count))) != 1 || strings.TrimSpace(string(count)) == pane {
		t.Fatalf("switch kept the idle source pane: %q", count)
	}
	if pins, err := os.ReadFile(filepath.Join(home, "pins.json")); err != nil || strings.Contains(string(pins), sourceID) {
		t.Fatalf("switch kept the source resume pin: %s: %v", pins, err)
	}
	listed, err := listSessions()
	if err != nil {
		t.Fatalf("list sessions after switch: %v", err)
	}
	cards := listed.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != targetID {
		t.Fatalf("switch left the old session in the live group: %+v", cards)
	}
	oldPage, err := sessionDetail(json.RawMessage(`{"id":"` + sourceID + `"}`))
	if err != nil || oldPage.(map[string]any)["replaced_by"] != targetID {
		t.Fatalf("old page did not follow the replacement: %v, %v", oldPage, err)
	}
	second, err := switchConversation(json.RawMessage(`{"id":"` + targetID + `","target":"` + sourceID + `"}`))
	if err != nil || second.(map[string]any)["session_id"] != sourceID {
		t.Fatalf("archived source should remain resumable: %v, %v", second, err)
	}
	count, _ = exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if len(strings.Fields(string(count))) != 1 {
		t.Fatalf("switch back left duplicate panes: %q", count)
	}
	runningPane := second.(map[string]any)["pane"].(string)
	running, _ := json.Marshal(map[string]any{"entries": map[string]any{sourceID: map[string]any{
		"session_id": sourceID, "tmux_socket": socket, "tmux_session": "work", "tmux_pane": runningPane,
		"agent_name": "codex", "status": "running", "ts": time.Now().UnixMilli(),
	}}})
	if err := os.WriteFile(filepath.Join(home, "attention.json"), running, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := switchConversation(json.RawMessage(`{"id":"` + sourceID + `","target":"` + targetID + `"}`)); err != nil {
		t.Fatalf("switch from running source: %v", err)
	}
	count, _ = exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if len(strings.Fields(string(count))) != 2 {
		t.Fatalf("switch interrupted the running source: %q", count)
	}
}

func TestSwitchCodexClearedConversationReusesBlankSourcePane(t *testing.T) {
	t.Setenv("WEZDECK_FORCE_FRESH_SESSION", "0")
	dir, socket, pane, attPath, _ := agyNewConvFixture(t, "codex")
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(dir, "settings"))
	_ = exec.Command("tmux", "-S", socket, "set-option", "-p", "-t", pane, "@wezterm_agent_profile", "codex").Run()
	const oldID = "77777777-7777-4777-8777-777777777777"
	const pendingID = "pending-88888888-8888-4888-8888-888888888888"
	codexHistoryFixture(t, dir, oldID, dir)
	doc, _ := json.Marshal(map[string]any{
		"entries": map[string]any{pendingID: map[string]any{
			"session_id": pendingID, "tmux_socket": socket, "tmux_session": "work", "tmux_pane": pane,
			"agent_name": "codex", "status": "idle", "ts": time.Now().UnixMilli(),
		}},
		"recent": []map[string]any{{
			"session_id": oldID, "tmux_socket": socket, "tmux_session": "work", "tmux_pane": pane,
			"agent_name": "codex", "cleared_to": pendingID, "last_status": "done", "archived_ts": time.Now().UnixMilli(),
		}},
	})
	if err := os.WriteFile(attPath, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "bin", "codex")
	if err := os.Remove(bin); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/bin/sh", bin); err != nil {
		t.Fatal(err)
	}
	launcher := filepath.Join(dir, "switch-launcher.sh")
	writeHistoryFixture(t, launcher, "#!/bin/sh\nexec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; cat'\n")
	lateLock := filepath.Join(dir, "late-lock-switch.sh")
	writeHistoryFixture(t, lateLock, "#!/bin/sh\nif [ \"${WEZDECK_FORCE_FRESH_SESSION:-0}\" = 1 ]; then exec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; cat'; fi\nexec "+bin+" -c 'printf \"Ask Codex to do anything\\n\"; sleep 0.7; printf \"\\033[2J\\033[HThis conversation is open in another app\\n\"; cat'\n")
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", lateLock)
	if _, err := switchConversation(json.RawMessage(`{"id":"` + pendingID + `","target":"` + oldID + `"}`)); err == nil {
		screen, _ := exec.Command("tmux", "-S", socket, "capture-pane", "-p", "-t", pane).Output()
		t.Fatalf("in-place late lock should fail and restore the blank source; screen=%q", screen)
	}
	blank, blankErr := sessionDetail(json.RawMessage(`{"id":"` + pendingID + `"}`))
	if blankErr != nil || blank.(map[string]any)["replaced_by"] != nil {
		t.Fatalf("blank pending session not restored after failed switch: %v, %v", blank, blankErr)
	}
	screen, _ := exec.Command("tmux", "-S", socket, "capture-pane", "-p", "-t", pane).Output()
	if strings.Contains(string(screen), "open in another app") {
		t.Fatalf("rollback left Codex lock screen in source pane: %q", screen)
	}
	t.Setenv("WEZDECK_SESSION_SWITCH_LAUNCHER", launcher)
	res, err := switchConversation(json.RawMessage(`{"id":"` + pendingID + `","target":"` + oldID + `"}`))
	if err != nil {
		t.Fatalf("switch old Codex in place: %v", err)
	}
	if res.(map[string]any)["pane"] != pane || res.(map[string]any)["session_id"] != oldID {
		t.Fatalf("switch did not reuse source pane: %+v", res)
	}
	panes, _ := exec.Command("tmux", "-S", socket, "list-panes", "-a", "-F", "#{pane_id}").Output()
	if strings.TrimSpace(string(panes)) != pane {
		t.Fatalf("in-place restore created a duplicate pane: %q", panes)
	}
	oldPage, detailErr := sessionDetail(json.RawMessage(`{"id":"` + pendingID + `"}`))
	if detailErr != nil || oldPage.(map[string]any)["replaced_by"] != oldID {
		t.Fatalf("pending URL did not follow restored id: %v, %v", oldPage, detailErr)
	}
}
