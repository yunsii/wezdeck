package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestParseClaudeTranscriptKeepsPromptsTextAndToolLines(t *testing.T) {
	lines := []string{
		`{"type":"user","message":{"role":"user","content":"帮我看看手机端"}}`,
		`{"type":"user","isMeta":true,"message":{"role":"user","content":"meta"}}`,
		`{"type":"user","message":{"role":"user","content":"<command-name>/goal</command-name>"}}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"好的"},{"type":"tool_use","name":"Bash","input":{"command":"ls web"}}]}}`,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"x"}]}}`,
		`not json`,
	}
	got := parseClaudeTranscript([]byte(strings.Join(lines, "\n")), 10)
	// the slash command shows as a system "slash" row (claude_command.go)
	want := []chatMessage{{Role: "user", Text: "帮我看看手机端"}, {Role: "system", Text: "/goal"}, {Role: "assistant", Text: "好的"}, {Role: "tool", Text: "Bash ls web"}}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for i := range want {
		if got[i].Role != want[i].Role || got[i].Text != want[i].Text {
			t.Fatalf("message %d: got %+v want %+v", i, got[i], want[i])
		}
	}
}

func TestClaudeMidTurnMessagesShowAsUserLines(t *testing.T) {
	lines := []string{
		`{"type":"user","message":{"role":"user","content":"先做这个"}}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"在做"}]}}`,
		// typed / sent from the phone while Claude was mid-turn
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"顺便改一下这个","commandMode":"prompt","origin":{"kind":"human"},"humanTurn":true}}`,
		// harness traffic stays out
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"<task-notification>x</task-notification>","commandMode":"task-notification","origin":{"kind":"task-notification"}}}`,
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"<agent-message>done</agent-message>","commandMode":"prompt","origin":{"kind":"peer"}}}`,
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"Goal set: x","commandMode":"prompt","origin":{"kind":"auto-continuation"}}}`,
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"<bash-input>ls</bash-input>","commandMode":"prompt"}}`,
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"旧版本没有 origin","commandMode":"prompt"}}`,
	}
	got := parseClaudeTranscript([]byte(strings.Join(lines, "\n")), 20)
	var users []string
	for _, m := range got {
		if m.Role == "user" {
			users = append(users, m.Text)
		}
	}
	if strings.Join(users, "|") != "先做这个|顺便改一下这个|旧版本没有 origin" {
		t.Fatalf("user lines: %q", users)
	}
}

func newDevice(t *testing.T) (*ecdsa.PrivateKey, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	raw := elliptic.Marshal(elliptic.P256(), key.X, key.Y) //nolint:staticcheck // uncompressed point, same as WebCrypto "raw"
	return key, base64.RawURLEncoding.EncodeToString(raw)
}

func signFrame(t *testing.T, key *ecdsa.PrivateKey, device string, w signedWrite) json.RawMessage {
	t.Helper()
	payload, _ := json.Marshal(w)
	digest := sha256.Sum256(payload)
	r, s, err := ecdsa.Sign(rand.Reader, key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	body, _ := json.Marshal(map[string]string{"device": device, "payload": string(payload), "sig": base64.RawURLEncoding.EncodeToString(sig)})
	return body
}

func TestVerifyWriteAcceptsOnlyApprovedFreshSignedRequests(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_REMOTE_DEVICES", filepath.Join(dir, "devices.json"))
	key, pub := newDevice(t)
	res, err := registerDevice(json.RawMessage(`{"public_key":"` + pub + `","name":"phone"}`))
	if err != nil || res.(map[string]any)["state"] != "pending" {
		t.Fatalf("register: %v %v", res, err)
	}
	id := res.(map[string]any)["id"].(string)
	w := signedWrite{Action: "send", Args: json.RawMessage(`{"id":"s","text":"hi"}`), TS: time.Now().UnixMilli(), Nonce: "n1"}
	if _, _, err := verifyWrite("send", signFrame(t, key, id, w)); err == nil || !strings.Contains(err.Error(), "not approved") {
		t.Fatalf("pending device must be refused, got %v", err)
	}
	s := loadDevices()
	s.Approved, s.Pending = s.Pending, nil
	if err := saveDevices(s); err != nil {
		t.Fatal(err)
	}
	got, device, err := verifyWrite("send", signFrame(t, key, id, w))
	if err != nil || device != id || string(got.Args) != `{"id":"s","text":"hi"}` {
		t.Fatalf("valid write refused: %v", err)
	}
	if _, _, err := verifyWrite("send", signFrame(t, key, id, w)); err == nil || !strings.Contains(err.Error(), "replayed") {
		t.Fatalf("replay must be refused, got %v", err)
	}
	if _, _, err := verifyWrite("key", signFrame(t, key, id, signedWrite{Action: "send", TS: time.Now().UnixMilli(), Nonce: "n2"})); err == nil {
		t.Fatal("action mismatch must be refused")
	}
	old := signedWrite{Action: "send", TS: time.Now().Add(-10 * time.Minute).UnixMilli(), Nonce: "n3"}
	if _, _, err := verifyWrite("send", signFrame(t, key, id, old)); err == nil || !strings.Contains(err.Error(), "expired") {
		t.Fatalf("stale write must be refused, got %v", err)
	}
	other, _ := newDevice(t)
	if _, _, err := verifyWrite("send", signFrame(t, other, id, signedWrite{Action: "send", TS: time.Now().UnixMilli(), Nonce: "n4"})); err == nil || !strings.Contains(err.Error(), "verify") {
		t.Fatalf("foreign key must be refused, got %v", err)
	}
	if _, _, err := verifyWrite("send", json.RawMessage(`{}`)); err == nil {
		t.Fatal("unsigned write must be refused")
	}
}

// Real tmux: a detached session running `cat` stands in for an agent TUI.
func TestSendPastesIntoTheSessionPaneUnderGuards(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	socket := filepath.Join(dir, "tmux.sock")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "t", "-x", "120", "-y", "20", fakeAgentBin(t, "claude", "cat")).CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	pane, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "t", "#{pane_id}").Output()
	write := func(status, kind string, extra ...map[string]any) {
		entry := map[string]any{
			"session_id": "sess-1", "tmux_socket": socket, "tmux_session": "t", "tmux_pane": strings.TrimSpace(string(pane)),
			"status": status, "waiting_kind": kind, "agent_name": "demo"}
		for _, m := range extra {
			for k, v := range m {
				entry[k] = v
			}
		}
		doc := map[string]any{"entries": map[string]any{"sess-1": entry}}
		data, _ := json.Marshal(doc)
		if err := os.WriteFile(filepath.Join(dir, "attention.json"), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))

	write("running", "", map[string]any{"agent_name": "codex"})
	if _, err := sendToSession(json.RawMessage(`{"id":"sess-1","text":"wrong pane"}`)); err == nil || !strings.Contains(err.Error(), "Codex pane is unavailable") {
		t.Fatalf("stale Codex entry must not paste into another program: %v", err)
	}
	write("running", "") // any agent takes input mid-turn (queued / steered by its TUI)
	if _, err := sendToSession(json.RawMessage(`{"id":"sess-1","text":"mid-turn"}`)); err != nil {
		t.Fatalf("running agent must take input, got %v", err)
	}
	write("waiting", "permission_prompt")
	if _, err := sendToSession(json.RawMessage(`{"id":"sess-1","text":"hello"}`)); err == nil || !strings.Contains(err.Error(), "confirmation") {
		t.Fatalf("permission prompt must block free text, got %v", err)
	}
	// turn over, only a background shell left: input is allowed
	write("running", "", map[string]any{"running_kind": "background",
		"bg": map[string]any{"tasks": []map[string]any{{"id": "b1", "type": "shell", "summary": "npm run dev"}}}})
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	card := list.(map[string]any)["sessions"].([]sessionCard)[0]
	if card.RunningKind != "background" || len(card.Background) != 1 || card.Background[0].Summary != "npm run dev" {
		t.Fatalf("background not reported: %+v", card)
	}
	if _, err := sendToSession(json.RawMessage(`{"id":"sess-1","text":"while bg runs"}`)); err != nil {
		t.Fatalf("background-only session must take input: %v", err)
	}
	write("done", "")
	list, err = listSessions()
	if err != nil || len(list.(map[string]any)["sessions"].([]sessionCard)) != 1 {
		t.Fatalf("list: %v %v", list, err)
	}
	if _, err := sendToSession(json.RawMessage(`{"id":"sess-1","text":"hello from phone"}`)); err != nil {
		t.Fatalf("send: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		screen, _ := exec.Command("tmux", "-S", socket, "capture-pane", "-p", "-t", "t").Output()
		if strings.Count(string(screen), "hello from phone") >= 2 { // echoed by the tty, then by cat
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("text never reached the pane:\n%s", screen)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if _, err := keyToSession(json.RawMessage(`{"id":"sess-1","key":"C-z"}`)); err == nil {
		t.Fatal("keys outside the allowlist must be refused")
	}
	if _, err := keyToSession(json.RawMessage(`{"id":"sess-1","key":"Escape"}`)); err != nil {
		t.Fatalf("allowed key: %v", err)
	}
	if _, err := keyToSession(json.RawMessage(`{"id":"sess-1","key":"C-c"}`)); err != nil {
		t.Fatalf("interrupt key: %v", err)
	}
}

func TestClaudeSessionTakesInputMidTurn(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	if err := os.MkdirAll(filepath.Join(home, ".claude", "projects", "p"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(home, ".claude", "projects", "p", "claude-1.jsonl"), []byte("{}\n"), 0o600)
	t.Setenv("HOME", home)
	socket := filepath.Join(dir, "s")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "c", fakeAgentBin(t, "claude", "cat")).CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	pane, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "c", "#{pane_id}").Output()
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{"claude-1": map[string]any{
		"session_id": "claude-1", "tmux_socket": socket, "tmux_session": "c",
		"tmux_pane": strings.TrimSpace(string(pane)), "status": "running"}}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	if _, err := sendToSession(json.RawMessage(`{"id":"claude-1","text":"queued while busy"}`)); err != nil {
		t.Fatalf("Claude must accept input mid-turn: %v", err)
	}
}

// An acknowledged session leaves .entries for recent[] but is still open:
// it must stay listed (idle, sendable) while its pane runs an agent, and a
// tombstone whose pane went back to a shell must not.
func TestArchivedSessionStaysListedWhilePaneRunsAnAgent(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	if err := os.Symlink(cat, filepath.Join(bin, "claude")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	for _, s := range []struct{ name, cmd string }{{"agent", filepath.Join(bin, "claude")}, {"shell", cat}} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", s.name, s.cmd).CombinedOutput(); err != nil {
			t.Fatalf("tmux: %s", out)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOf := func(session string) string {
		out, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", session, "#{pane_id}").Output()
		return strings.TrimSpace(string(out))
	}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "old-1", "tmux_socket": socket, "tmux_session": "agent", "tmux_pane": paneOf("agent"), "last_status": "done", "archived_ts": 100, "agent_name": "a"},
		{"session_id": "older-1", "tmux_socket": socket, "tmux_session": "agent", "tmux_pane": paneOf("agent"), "last_status": "done", "archived_ts": 50},
		{"session_id": "gone-1", "tmux_socket": socket, "tmux_session": "shell", "tmux_pane": paneOf("shell"), "last_status": "done", "archived_ts": 90},
	}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond) // let tmux settle pane_current_command
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != "old-1" || cards[0].Status != "idle" {
		t.Fatalf("want only the newest archived agent pane as idle, got %+v", cards)
	}
	if _, err := sendToSession(json.RawMessage(`{"id":"old-1","text":"back again"}`)); err != nil {
		t.Fatalf("idle archived session must take input: %v", err)
	}
	// 在终端中打开: the desk's sessions/focus finds it in recent[] by id + archived_ts
	detail, err := sessionDetail(json.RawMessage(`{"id":"old-1"}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := detail.(map[string]any)["focus"]; !reflect.DeepEqual(got, map[string]any{"session_id": "old-1", "recent": true, "archived_ts": int64(100), "detached": true, "tmux_session": "agent"}) {
		t.Fatalf("archived focus: %#v", got)
	}
}

func TestCrossAgentTranscriptsDoNotFollowFreshPane(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	for _, id := range []string{"active-grok", "detached-grok"} {
		grokDir := filepath.Join(home, ".grok", "sessions", "%2Fwork", id)
		_ = os.MkdirAll(grokDir, 0o755)
		_ = os.WriteFile(filepath.Join(grokDir, "chat_history.jsonl"), []byte("{}\n"), 0o600)
	}
	t.Setenv("HOME", home)
	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	for _, name := range []string{"agy", "grok"} {
		if err := os.Symlink(cat, filepath.Join(bin, name)); err != nil {
			t.Fatal(err)
		}
	}
	socket := filepath.Join(dir, "s")
	for _, s := range []struct{ name, cmd string }{
		{"fresh-recent", filepath.Join(bin, "agy")},
		{"fresh-active", filepath.Join(bin, "agy")},
		{"detached", filepath.Join(bin, "grok")},
	} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", s.name, s.cmd).CombinedOutput(); err != nil {
			t.Fatalf("tmux %s: %s", s.name, out)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOf := func(session string) string {
		out, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", session, "#{pane_id}").Output()
		return strings.TrimSpace(string(out))
	}
	for _, session := range []string{"fresh-recent", "fresh-active"} {
		_ = exec.Command("tmux", "-S", socket, "set-option", "-p", "-t", paneOf(session), "@wezterm_pane_role", "agent-cli:agy").Run()
	}
	write := func(cleared string) {
		doc, _ := json.Marshal(map[string]any{
			"entries": map[string]any{"active-grok": map[string]any{
				"session_id": "active-grok", "agent_name": "grok", "tmux_socket": socket,
				"tmux_session": "fresh-active", "tmux_pane": paneOf("fresh-active"), "status": "running"}},
			"recent": []map[string]any{
				{"session_id": "recent-grok", "agent_name": "grok", "tmux_socket": socket, "tmux_session": "fresh-recent",
					"tmux_pane": paneOf("fresh-recent"), "last_status": "done", "archived_ts": 200, "cleared_to": cleared},
				{"session_id": "detached-grok", "agent_name": "grok", "tmux_socket": socket, "tmux_session": "detached",
					"tmux_pane": paneOf("detached"), "last_status": "done", "archived_ts": 100},
			}})
		_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond)
	write("")
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	// active-grok carries a stale .grok transcript on an Agy pane and recent-grok
	// is an archived Grok entry on an Agy pane: both cross-agent entries are
	// filtered out, leaving only the real detached Grok pane.
	if len(cards) != 1 || cards[0].ID != "detached-grok" || cards[0].Agent != "grok" || !cards[0].Detached {
		t.Fatalf("cross-agent Grok entries on Agy panes must be filtered out, got %+v", cards)
	}
	// A direct detail read on the stale id must also ignore the cross-agent
	// Grok transcript and report the live Agy pane's identity.
	detail, err := sessionDetail(json.RawMessage(`{"id":"active-grok"}`))
	if err != nil {
		t.Fatal(err)
	}
	detailMap := detail.(map[string]any)
	if detailMap["agent"] != "agy" {
		t.Fatalf("cross-agent detail must report live pane agent agy, got %+v", detailMap["agent"])
	}
	if msgs, _ := detailMap["messages"].([]chatMessage); len(msgs) != 0 {
		t.Fatalf("cross-agent detail must not load stale Grok transcript, got %d messages", len(msgs))
	}
	write("pending-fresh-agy")
	list, err = listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards = list.(map[string]any)["sessions"].([]sessionCard)
	byID := map[string]sessionCard{}
	for _, card := range cards {
		byID[card.ID] = card
	}
	if len(cards) != 2 || byID["pending-fresh-agy"].AgentProfile != "agy" ||
		byID["pending-fresh-agy"].Agent != "agy" || byID["detached-grok"].Agent != "grok" {
		t.Fatalf("cleared fresh pane must become an empty Agy card with live pane agent, got %+v", cards)
	}
}

// /new or /clear: the hook marked the archived session cleared_to a new
// one with no entry yet. The list shows the new one in its place, the old id
// answers replaced_by, and the new one takes input.
func TestClearedPaneListsTheNewSession(t *testing.T) {
	useTempSessionStore(t)
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	if err := os.Symlink(cat, filepath.Join(bin, "claude")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "agent", filepath.Join(bin, "claude")).CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOut, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", "agent", "#{pane_id}").Output()
	pane := strings.TrimSpace(string(paneOut))
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "before-clear", "tmux_socket": socket, "tmux_session": "agent", "tmux_pane": pane,
			"last_status": "done", "archived_ts": 100, "agent_name": "old title", "last_user_prompt": "old prompt",
			"cleared_to": "new-after-clear"},
	}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond)
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != "new-after-clear" || cards[0].LastPrompt != "" || cards[0].Name != "" {
		t.Fatalf("want the new session in place of the cleared one, got %+v", cards)
	}
	// /clear starts the next chat of the same session (docs/session-identity.md)
	if store := currentSessionStore(); store.ByAgent["new-after-clear"] == "" ||
		store.ByAgent["new-after-clear"] != store.ByAgent["before-clear"] {
		t.Fatalf("want before-clear and new-after-clear in one session, got %v", store.ByAgent)
	}
	old, err := sessionDetail(json.RawMessage(`{"id":"before-clear"}`))
	if err != nil || old.(map[string]any)["replaced_by"] != "new-after-clear" {
		t.Fatalf("old id should point at the new one: %v %v", old, err)
	}
	if _, err := sendToSession(json.RawMessage(`{"id":"new-after-clear","text":"first message"}`)); err != nil {
		t.Fatalf("the new session must take input: %v", err)
	}
	// it has no attention row yet: focus goes through the cleared one's
	detail, err := sessionDetail(json.RawMessage(`{"id":"new-after-clear"}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := detail.(map[string]any)["focus"]; !reflect.DeepEqual(got, map[string]any{"session_id": "before-clear", "recent": true, "archived_ts": int64(100), "detached": true, "tmux_session": "agent"}) {
		t.Fatalf("cleared-pane focus: %#v", got)
	}
}

func TestClearedSessionStillListedWhenPinnedElsewhere(t *testing.T) {
	useTempSessionStore(t)
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	if err := os.Symlink(cat, filepath.Join(bin, "claude")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	for _, name := range []string{"a", "b"} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", name, filepath.Join(bin, "claude")).CombinedOutput(); err != nil {
			t.Fatalf("tmux %s: %s", name, out)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOf := func(session string) string {
		out, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", session, "#{pane_id}").Output()
		return strings.TrimSpace(string(out))
	}
	paneA, paneB := paneOf("a"), paneOf("b")
	_ = exec.Command("tmux", "-S", socket, "set-option", "-p", "-t", paneB, "@wezterm_agent_session_id", "old-still-live").Run()
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "old-still-live", "tmux_socket": socket, "tmux_session": "a", "tmux_pane": paneA,
			"last_status": "done", "archived_ts": 100, "cleared_to": "fresh-on-a"},
	}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond)
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	ids := map[string]bool{}
	for _, c := range cards {
		ids[c.ID] = true
	}
	if !ids["fresh-on-a"] || !ids["old-still-live"] {
		t.Fatalf("want both fresh-on-a and old-still-live, got %+v", cards)
	}
	// the id still live on its own pane is not a chat of fresh-on-a's session
	if store := currentSessionStore(); store.ByAgent["old-still-live"] == store.ByAgent["fresh-on-a"] {
		t.Fatalf("old-still-live joined fresh-on-a's session: %v", store.ByAgent)
	}
}

func TestDropEmptyHandoffSplashWhenPriorStillListed(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".grok", "sessions", "proj", "prior-with-chat")
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(filepath.Join(dir, "chat_history.jsonl"), []byte(
		"{\"type\":\"user\",\"content\":\"hello from prior\"}\n{\"type\":\"assistant\",\"content\":\"hi\"}\n",
	), 0o600)
	cards := []sessionCard{
		{ID: "prior-with-chat", Worktree: "/wt", Status: "idle"},
		{ID: "splash-after-resume", Worktree: "/wt", Status: "idle"},
		{ID: "lonely-empty", Worktree: "/only", Status: "idle"},
	}
	recent := []recentEntry{
		{attentionEntry: attentionEntry{SessionID: "prior-with-chat"}, ClearedTo: "splash-after-resume"},
	}
	got := dropEmptyHandoffSplashes(cards, recent)
	ids := map[string]bool{}
	for _, c := range got {
		ids[c.ID] = true
	}
	if !ids["prior-with-chat"] || ids["splash-after-resume"] || !ids["lonely-empty"] {
		t.Fatalf("want prior+lonely, drop splash; got %+v", got)
	}
}

func TestReplacementForArchivedUsesPaneWhenClearedToMissing(t *testing.T) {
	recent := []recentEntry{{attentionEntry: attentionEntry{
		SessionID:  "old-session",
		TmuxSocket: "/tmp/wezdeck.sock",
		TmuxPane:   "%7",
	}}}
	entries := map[string]attentionEntry{
		"new-session": {SessionID: "new-session", TmuxSocket: "/tmp/wezdeck.sock", TmuxPane: "%7"},
	}
	if got := replacementForArchived("old-session", recent, entries); got != "new-session" {
		t.Fatalf("want pane replacement, got %q", got)
	}
	if got := replacementForArchived("other-session", recent, entries); got != "" {
		t.Fatalf("unrelated session must not be replaced, got %q", got)
	}
}

// A test fixture that leaked into the live attention file reused a real pane
// number under another tmux session (2026-12-01). It must not take over the
// session that really runs in that pane.
func TestReplacementForArchivedIgnoresOtherTmuxSession(t *testing.T) {
	recent := []recentEntry{{attentionEntry: attentionEntry{
		SessionID:   "real-session",
		TmuxSocket:  "/tmp/wezdeck.sock",
		TmuxSession: "wezdeck-history-a",
		TmuxPane:    "%1",
	}}}
	entries := map[string]attentionEntry{
		"sid-new": {SessionID: "sid-new", TmuxSocket: "/tmp/wezdeck.sock", TmuxSession: "fixture_session", TmuxPane: "%1"},
	}
	if got := replacementForArchived("real-session", recent, entries); got != "" {
		t.Fatalf("entry from another tmux session must not replace, got %q", got)
	}
	entries["sid-clear"] = attentionEntry{SessionID: "sid-clear", TmuxSocket: "/tmp/wezdeck.sock", TmuxSession: "wezdeck-history-a", TmuxPane: "%1"}
	if got := replacementForArchived("real-session", recent, entries); got != "sid-clear" {
		t.Fatalf("same tmux session /clear must replace, got %q", got)
	}
}

func TestPendingFreshSessionFollowsFirstPrompt(t *testing.T) {
	dir := t.TempDir()
	attention := filepath.Join(dir, "attention.json")
	doc, err := json.Marshal(map[string]any{
		"entries": map[string]any{
			"real-session": map[string]any{"session_id": "real-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%107", "status": "running"},
		},
		"recent": []map[string]any{
			{"session_id": "old-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%107", "archived_ts": int64(100), "cleared_to": "pending-fresh"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(attention, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	for _, id := range []string{"old-session", "pending-fresh"} {
		got, err := sessionDetail(json.RawMessage(`{"id":"` + id + `"}`))
		if err != nil || got.(map[string]any)["replaced_by"] != "real-session" {
			t.Fatalf("%s: want real-session replacement, got %v, %v", id, got, err)
		}
	}
}

func TestSessionDetailFollowsNewRolloutWithoutClearedTo(t *testing.T) {
	dir := t.TempDir()
	attention := filepath.Join(dir, "attention.json")
	doc, err := json.Marshal(map[string]any{
		"entries": map[string]any{
			"new-session": map[string]any{"session_id": "new-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%107", "status": "running"},
		},
		"recent": []map[string]any{
			{"session_id": "old-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%107", "archived_ts": int64(100)},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(attention, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	for _, includeArchived := range []bool{false, true} {
		got, err := sessionDetailFor(json.RawMessage(`{"id":"old-session"}`), includeArchived)
		if err != nil || got.(map[string]any)["replaced_by"] != "new-session" {
			t.Fatalf("includeArchived=%t: want replacement, got %v, %v", includeArchived, got, err)
		}
	}
}

func TestLocalListOmitsArchivedCodexReplacedInSamePane(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	for _, id := range []string{"old-session", "other-session"} {
		path := filepath.Join(dir, ".codex", "sessions", "2026", "11", "26", "rollout-2026-11-26T11-40-02-"+id+".jsonl")
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("{}\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	attention := filepath.Join(dir, "attention.json")
	now := time.Now().UnixMilli()
	doc, err := json.Marshal(map[string]any{
		"entries": map[string]any{
			"new-session": map[string]any{"session_id": "new-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%107", "status": "running"},
		},
		"recent": []map[string]any{
			{"session_id": "old-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%107", "last_status": "done", "archived_ts": now},
			{"session_id": "other-session", "tmux_socket": "/tmp/wezdeck.sock", "tmux_pane": "%108", "last_status": "done", "archived_ts": now},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(attention, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	list, err := listSessionsFor(true)
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != "other-session" {
		t.Fatalf("only unrelated archived pane should remain: %+v", cards)
	}
}

func TestSessionFocusLiveEntry(t *testing.T) {
	if got := sessionFocus("live-1", attentionEntry{SessionID: "live-1", Status: "running"}); !reflect.DeepEqual(got, map[string]any{"session_id": "live-1"}) {
		t.Fatalf("live focus: %#v", got)
	}
}

func TestPendingGrokPlanApproval(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	updates := filepath.Join(dir, "updates.jsonl")
	_ = os.WriteFile(updates, []byte(
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"plan-1","title":"exit_plan_mode"}}}`+"\n",
	), 0o600)
	if !pendingGrokPlanApproval(chat) {
		t.Fatal("open exit_plan_mode should await approval")
	}
	_ = os.WriteFile(updates, []byte(strings.Join([]string{
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"plan-1","title":"exit_plan_mode"}}}`,
		`{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"plan-1","status":"completed"}}}`,
	}, "\n")), 0o600)
	if pendingGrokPlanApproval(chat) {
		t.Fatal("completed exit_plan_mode must clear awaiting")
	}
}

func TestPendingGrokPlanApprovalClearsOnTurnCompleted(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	updates := filepath.Join(dir, "updates.jsonl")
	_ = os.WriteFile(updates, []byte(strings.Join([]string{
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"plan-1","title":"exit_plan_mode"}}}`,
		`{"params":{"update":{"sessionUpdate":"turn_completed","stop_reason":"cancelled"}}}`,
	}, "\n")), 0o600)
	if pendingGrokPlanApproval(chat) {
		t.Fatal("turn_completed (Ctrl+C) must clear awaiting plan")
	}
}

func TestPendingGrokPlanApprovalRespectsPlanModeFile(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "updates.jsonl"), []byte(
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"plan-1","title":"exit_plan_mode"}}}`+"\n",
	), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "plan_mode.json"), []byte(
		`{"state":"Active","awaiting_plan_approval":false}`,
	), 0o600)
	if pendingGrokPlanApproval(chat) {
		t.Fatal("plan_mode.json awaiting_plan_approval=false must win over open exit_plan_mode")
	}
	_ = os.WriteFile(filepath.Join(dir, "plan_mode.json"), []byte(
		`{"state":"Active","awaiting_plan_approval":true}`,
	), 0o600)
	if !pendingGrokPlanApproval(chat) {
		t.Fatal("plan_mode.json awaiting_plan_approval=true keeps updates pending")
	}
}

func TestPendingGrokPlanOnlyWhileAwaitingApproval(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "plan.md"), []byte("# draft plan\n\nstill writing\n"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "updates.jsonl"), []byte("{}\n"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "plan_mode.json"), []byte(
		`{"state":"Active","awaiting_plan_approval":false}`,
	), 0o600)
	if got := (grokAdapter{}).PendingPlan(chat); got != nil {
		t.Fatalf("Active but not awaiting must not surface plan.md early: %#v", got)
	}
	_ = os.WriteFile(filepath.Join(dir, "updates.jsonl"), []byte(
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"plan-1","title":"exit_plan_mode"}}}`+"\n",
	), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "plan_mode.json"), []byte(
		`{"state":"Active","awaiting_plan_approval":true}`,
	), 0o600)
	got := (grokAdapter{}).PendingPlan(chat)
	if got == nil || got["awaiting_approval"] != true || got["excerpt"] == nil {
		t.Fatalf("awaiting approval should surface plan: %#v", got)
	}
}

func TestPendingGrokElicitationParsesUnansweredAsk(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	updates := filepath.Join(dir, "updates.jsonl")
	_ = os.WriteFile(updates, []byte(strings.Join([]string{
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"ask-1","title":"ask_user_question","rawInput":{"questions":[{"question":"Pick one?","options":[{"label":"A","description":"alpha"},{"label":"B","description":"beta"}]}]}}}}`,
		`{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"other","status":"completed"}}}`,
	}, "\n")), 0o600)
	el := pendingGrokElicitation(chat)
	if el == nil || el.ToolCallID != "ask-1" || len(el.Questions) != 1 || len(el.Questions[0].Options) != 2 {
		t.Fatalf("pending ask: %+v", el)
	}
	_ = os.WriteFile(updates, append([]byte("\n"), []byte(
		`{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"ask-1","status":"completed"}}}`+"\n",
	)...), 0o600)
	// rewrite full file with completed ask
	_ = os.WriteFile(updates, []byte(strings.Join([]string{
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"ask-1","title":"ask_user_question","rawInput":{"questions":[{"question":"Pick one?","options":[{"label":"A"},{"label":"B"}]}]}}}}`,
		`{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"ask-1","status":"completed"}}}`,
	}, "\n")), 0o600)
	if pendingGrokElicitation(chat) != nil {
		t.Fatal("completed ask must not stay pending")
	}
}

func TestGrokElicitationTracksTerminalQuestion(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	updates := `{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"ask-1","title":"ask_user_question","rawInput":{"questions":[{"question":"First?"},{"question":"Second?"},{"question":"Third?"}]}}}}`
	if err := os.WriteFile(filepath.Join(dir, "updates.jsonl"), []byte(updates), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		screen string
		want   int
	}{
		{"  ┃  [2/3] ↑/↓ navigate · ←/→ question · y copy    Enter:next", 2},
		{"  ┃  [2/3] ↑/↓ navigate · ←/→ question\n  ┃  [3/3] ↑/↓ navigate · ←/→ question", 3},
		{"  ┃  [2/4] ↑/↓ navigate · ←/→ question", 0},
		{"  ┃  [4/3] ↑/↓ navigate · ←/→ question", 0},
	} {
		ask := (grokAdapter{}).PendingAsk(chat, tt.screen)
		if ask == nil || ask.CurrentStep != tt.want {
			t.Errorf("screen %q: ask=%+v, want step %d", tt.screen, ask, tt.want)
		}
	}
}

func TestPendingGrokElicitationClearsOnTurnCompleted(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	updates := filepath.Join(dir, "updates.jsonl")
	_ = os.WriteFile(updates, []byte(strings.Join([]string{
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"ask-1","title":"ask_user_question","rawInput":{"questions":[{"question":"Pick?","options":[{"label":"A"},{"label":"B"}]}]}}}}`,
		`{"params":{"update":{"sessionUpdate":"turn_completed","stop_reason":"cancelled"}}}`,
	}, "\n")), 0o600)
	if pendingGrokElicitation(chat) != nil {
		t.Fatal("turn_completed (Ctrl+C) must clear unanswered Ask")
	}
}

func TestPendingGrokElicitationClearsOnCancelledStatus(t *testing.T) {
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	updates := filepath.Join(dir, "updates.jsonl")
	_ = os.WriteFile(updates, []byte(strings.Join([]string{
		`{"params":{"update":{"sessionUpdate":"tool_call","toolCallId":"ask-1","title":"ask_user_question","rawInput":{"questions":[{"question":"Pick?","options":[{"label":"A"}]}]}}}}`,
		`{"params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"ask-1","status":"cancelled"}}}`,
	}, "\n")), 0o600)
	if pendingGrokElicitation(chat) != nil {
		t.Fatal("status=cancelled must clear Ask")
	}
}

func TestReadSessionTitleClaudeAndGrok(t *testing.T) {
	dir := t.TempDir()
	claude := filepath.Join(dir, "c.jsonl")
	_ = os.WriteFile(claude, []byte(
		`{"type":"user","message":{"role":"user","content":"hi"}}`+"\n"+
			`{"type":"ai-title","aiTitle":"First title"}`+"\n"+
			`{"type":"ai-title","aiTitle":"Renamed title"}`+"\n",
	), 0o600)
	if got := readSessionTitle(claude, "claude"); got != "Renamed title" {
		t.Fatalf("claude title=%q", got)
	}
	grokDir := filepath.Join(dir, "g")
	_ = os.MkdirAll(grokDir, 0o755)
	chat := filepath.Join(grokDir, "chat_history.jsonl")
	_ = os.WriteFile(chat, []byte("{}\n"), 0o600)
	_ = os.WriteFile(filepath.Join(grokDir, "summary.json"), []byte(
		`{"generated_title":"Grok auto title","session_summary":"fallback"}`,
	), 0o600)
	if got := readSessionTitle(chat, "grok"); got != "Grok auto title" {
		t.Fatalf("grok title=%q", got)
	}
}

func TestMainWorktreeFromGitCommon(t *testing.T) {
	cases := []struct{ in, want string }{
		{"/home/yuns/github/wezterm-config/.git", "/home/yuns/github/wezterm-config"},
		{"/home/yuns/github/wezterm-config/.git/worktrees/dev-foo", "/home/yuns/github/wezterm-config"},
		{"/tmp/not-git", ""},
	}
	for _, c := range cases {
		if got := mainWorktreeFromGitCommon(c.in); got != c.want {
			t.Fatalf("mainWorktreeFromGitCommon(%q)=%q want %q", c.in, got, c.want)
		}
	}
	if paneRole(1) != "primary" || paneRole(2) != "secondary" {
		t.Fatal("paneRole: index 1 primary, else secondary")
	}
}

// Grok panes run under grok-focus-filter.py, so pane_current_command is
// python3. Archived ones must still list as idle when a Grok transcript
// (or agent_name) identifies them; plain python3 must not.
func TestArchivedGrokPython3PaneStaysListed(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	grokDir := filepath.Join(home, ".grok", "sessions", "%2Fwork", "grok-py")
	if err := os.MkdirAll(grokDir, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(grokDir, "chat_history.jsonl"), []byte("{}\n"), 0o600)
	t.Setenv("HOME", home)

	bin := filepath.Join(dir, "bin")
	_ = os.MkdirAll(bin, 0o755)
	cat, _ := exec.LookPath("cat")
	if err := os.Symlink(cat, filepath.Join(bin, "python3")); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "s")
	for _, s := range []struct{ name, cmd string }{
		{"grok", filepath.Join(bin, "python3")},
		{"plain", filepath.Join(bin, "python3")},
	} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", s.name, s.cmd).CombinedOutput(); err != nil {
			t.Fatalf("tmux: %s", out)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOf := func(session string) string {
		out, _ := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", session, "#{pane_id}").Output()
		return strings.TrimSpace(string(out))
	}
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "grok-py", "tmux_socket": socket, "tmux_session": "grok", "tmux_pane": paneOf("grok"), "last_status": "done", "archived_ts": 200, "agent_name": ""},
		{"session_id": "plain-py", "tmux_socket": socket, "tmux_session": "plain", "tmux_pane": paneOf("plain"), "last_status": "done", "archived_ts": 190, "agent_name": "script"},
	}})
	_ = os.WriteFile(filepath.Join(dir, "attention.json"), doc, 0o600)
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(dir, "attention.json"))
	time.Sleep(200 * time.Millisecond)
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != "grok-py" || cards[0].Status != "idle" {
		t.Fatalf("want only archived Grok-under-python3 as idle, got %+v", cards)
	}
}

func TestArchivedAgyUnderBashStaysListedOnlyWhileAgyRuns(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Skip("sleep not installed")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "agy")
	body, err := os.ReadFile(sleep)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, body, 0o755); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "tmux.sock")
	for _, session := range []struct{ name, command string }{
		{"agy", "bash -c '" + bin + " 60 & wait'"},
		{"plain", "bash -c 'sleep 60 & wait'"},
	} {
		if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", session.name, session.command).CombinedOutput(); err != nil {
			t.Fatalf("tmux %s: %s: %v", session.name, out, err)
		}
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	paneOf := func(session string) string {
		out, err := exec.Command("tmux", "-S", socket, "display-message", "-p", "-t", session, "#{pane_id}").Output()
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(out))
	}
	agyPane, plainPane := paneOf("agy"), paneOf("plain")
	agyEntry := attentionEntry{SessionID: "agy-session", AgentName: "agy", TmuxSocket: socket, TmuxPane: agyPane}
	deadline := time.Now().Add(5 * time.Second)
	for !paneHasProcess(agyEntry, "agy") && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if _, _, cmd, _, _, alive := paneState(agyEntry); !alive || cmd != "bash" {
		t.Fatalf("expected a bash pane wrapping agy, got command %q alive=%t", cmd, alive)
	}
	if !paneHasProcess(agyEntry, "agy") {
		t.Fatal("fake agy process did not start below the bash pane")
	}
	home := filepath.Join(dir, "home")
	logDir := filepath.Join(home, ".gemini", "antigravity-cli", "brain", "agy-session", ".system_generated", "logs")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(logDir, "transcript_full.jsonl"), []byte(`{"type":"USER_INPUT","content":"test"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	now := time.Now().UnixMilli()
	doc, _ := json.Marshal(map[string]any{"entries": map[string]any{}, "recent": []map[string]any{
		{"session_id": "agy-session", "tmux_socket": socket, "tmux_session": "agy", "tmux_pane": agyPane, "agent_name": "agy", "last_status": "done", "archived_ts": now},
		{"session_id": "plain-session", "tmux_socket": socket, "tmux_session": "plain", "tmux_pane": plainPane, "agent_name": "agy", "last_status": "done", "archived_ts": now - 1},
	}})
	attention := filepath.Join(dir, "attention.json")
	if err := os.WriteFile(attention, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_ATTENTION_FILE", attention)
	list, err := listSessions()
	if err != nil {
		t.Fatal(err)
	}
	cards := list.(map[string]any)["sessions"].([]sessionCard)
	if len(cards) != 1 || cards[0].ID != "agy-session" || cards[0].Agent != "agy" || cards[0].Status != "idle" {
		t.Fatalf("want only completed Agy with a live child process, got %+v", cards)
	}
}

func TestTranscriptKeepsToolDetailsAndParsesIncrementally(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	write := func(lines ...string) {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		for _, l := range lines {
			_, _ = f.WriteString(l + "\n")
		}
		f.Close()
	}
	write(
		`{"type":"user","message":{"content":"改一下标题"}}`,
		`{"type":"assistant","message":{"id":"m1","model":"claude-x","usage":{"input_tokens":5,"cache_creation_input_tokens":100,"cache_read_input_tokens":900,"output_tokens":40},"content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"a.md","old_string":"旧标题","new_string":"新标题"}}]}}`,
		`{"type":"assistant","message":{"id":"m1","model":"claude-x","usage":{"input_tokens":5,"cache_creation_input_tokens":100,"cache_read_input_tokens":900,"output_tokens":40},"content":[{"type":"text","text":""}]}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"The file a.md has been updated."}]}}`,
	)
	tr, err := loadTranscript(path, "claude")
	if err != nil || len(tr.messages) != 2 {
		t.Fatalf("first read: %v %+v", err, tr)
	}
	edit := tr.messages[1]
	if edit.Tool != "Edit" || edit.Text != "Edit a.md" || edit.Body != "- 旧标题\n+ 新标题" || !strings.Contains(edit.Result, "updated") ||
		edit.File != "a.md" || edit.Added != 1 || edit.Removed != 1 {
		t.Fatalf("tool details: %+v", edit)
	}
	if u := tr.usage; u.Model != "claude-x" || u.Context != 1005 || u.Turns != 1 || u.Output != 40 || u.CacheRead != 900 {
		t.Fatalf("usage (one reply over two lines counts once): %+v", u)
	}
	offset := tr.offset
	write(`{"type":"assistant","message":{"content":[{"type":"text","text":"改好了"}]}}`)
	tr, _ = loadTranscript(path, "claude")
	if len(tr.messages) != 3 || tr.messages[2].Text != "改好了" || tr.offset <= offset {
		t.Fatalf("incremental read: %+v", tr.messages)
	}
	// a partial trailing line waits for the rest
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	_, _ = f.WriteString(`{"type":"user","message":{"content":"半`)
	f.Close()
	tr, _ = loadTranscript(path, "claude")
	if len(tr.messages) != 3 {
		t.Fatalf("partial line must wait: %d", len(tr.messages))
	}
}

func TestToolCallPendingUntilItsResult(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pending.jsonl")
	appendLine := func(l string) {
		f, _ := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		_, _ = f.WriteString(l + "\n")
		f.Close()
	}
	appendLine(`{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t9","name":"Bash","input":{"command":"go test ./..."}}]}}`)
	tr, err := loadTranscript(path, "claude")
	if err != nil || len(tr.messages) != 1 || !tr.messages[0].Pending {
		t.Fatalf("a call without its result is pending: %v %+v", err, tr.messages)
	}
	appendLine(`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t9","content":""}]}}`)
	tr, _ = loadTranscript(path, "claude")
	if tr.messages[0].Pending {
		t.Fatalf("an (empty) result ends pending: %+v", tr.messages[0])
	}
}

func TestGrokAndCodexTranscriptsParseAlike(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	grokDir := filepath.Join(home, ".grok", "sessions", "%2Fwork", "grok-1")
	_ = os.MkdirAll(grokDir, 0o755)
	_ = os.WriteFile(filepath.Join(grokDir, "chat_history.jsonl"), []byte(strings.Join([]string{
		`{"type":"system","content":"You are Grok"}`,
		`{"type":"user","content":[{"type":"text","text":"<user_info>x</user_info>\n<user_query>修一下按钮</user_query>"}]}`,
		`{"type":"reasoning","summary":[]}`,
		`{"type":"assistant","model_id":"grok-4.5","content":"好的","tool_calls":[{"id":"c1","name":"search_replace","arguments":"{\"file_path\":\"b.tsx\",\"old_string\":\"a\",\"new_string\":\"b\\nc\"}"}]}`,
		`{"type":"tool_result","tool_call_id":"c1","content":"ok"}`,
	}, "\n")+"\n"), 0o600)
	codexDir := filepath.Join(home, ".codex", "sessions", "2026", "11", "22")
	_ = os.MkdirAll(codexDir, 0o755)
	_ = os.WriteFile(filepath.Join(codexDir, "rollout-2026-11-22T00-00-00-codex-1.jsonl"), []byte(strings.Join([]string{
		`{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model":"gpt-5.5"}}}`,
		`{"type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"rules"}]}}`,
		`{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"跑测试"}]}}`,
		`{"type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":[\"bash\",\"-lc\",\"go test ./...\"]}","call_id":"k1"}}`,
		`{"type":"response_item","payload":{"type":"function_call_output","call_id":"k1","output":"ok"}}`,
		`{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"通过了"}]}}`,
		`{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":5000},"total_token_usage":{"input_tokens":9000,"cached_input_tokens":4000,"output_tokens":300},"model_context_window":272000}}}`,
	}, "\n")+"\n"), 0o600)

	path, agent := findTranscript("grok-1")
	if agent != "grok" {
		t.Fatalf("grok not found: %q %q", path, agent)
	}
	g, err := loadTranscript(path, agent)
	if err != nil || len(g.messages) != 3 || g.messages[0].Text != "修一下按钮" || g.usage.Model != "grok-4.5" {
		t.Fatalf("grok: %v %+v %+v", err, g.messages, g.usage)
	}
	if tool := g.messages[2]; tool.File != "b.tsx" || tool.Added != 2 || tool.Removed != 1 || tool.Result != "ok" {
		t.Fatalf("grok tool: %+v", tool)
	}
	path, agent = findTranscript("codex-1")
	if agent != "codex" {
		t.Fatalf("codex not found: %q %q", path, agent)
	}
	c, err := loadTranscript(path, agent)
	if err != nil || len(c.messages) != 3 || c.messages[0].Text != "跑测试" || c.messages[2].Text != "通过了" {
		t.Fatalf("codex: %v %+v", err, c.messages)
	}
	if tool := c.messages[1]; tool.Body != "bash -lc go test ./..." || tool.Result != "ok" {
		t.Fatalf("codex tool: %+v", tool)
	}
	if u := c.usage; u.Model != "gpt-5.5" || u.Context != 5000 || u.ContextLimit != 272000 || u.Output != 300 || u.CacheRead != 4000 {
		t.Fatalf("codex usage: %+v", u)
	}
}

func TestClaudeCompactionBecomesMarkerNotUserMessage(t *testing.T) {
	data := []byte(strings.Join([]string{
		`{"type":"user","timestamp":"t1","message":{"content":"before compaction"}}`,
		`{"type":"system","subtype":"compact_boundary","timestamp":"t2","compactMetadata":{"trigger":"auto"}}`,
		`{"type":"user","isCompactSummary":true,"timestamp":"t3","message":{"content":"This session is being continued from a previous conversation"}}`,
		`{"type":"user","timestamp":"t4","message":{"content":"after compaction"}}`,
	}, "\n"))
	msgs := parseClaudeTranscript(data, 100)
	if len(msgs) != 3 {
		t.Fatalf("want 3 messages (prompt, marker, prompt), got %d: %+v", len(msgs), msgs)
	}
	m := msgs[1]
	if m.Role != "system" || m.Kind != "compact" || m.Text != "auto" || !strings.HasPrefix(m.Body, "This session is being continued") {
		t.Fatalf("compact marker wrong: %+v", m)
	}
	for _, x := range msgs {
		if x.Role == "user" && strings.Contains(x.Text, "being continued") {
			t.Fatalf("summary leaked as a user message")
		}
	}
	tr := &transcript{messages: msgs}
	if n, last := tr.compactions(); n != 1 || last != 1 {
		t.Fatalf("compactions = %d,%d", n, last)
	}
}

func TestClaudePastedPhoneMessageIsKept(t *testing.T) {
	data := []byte(strings.Join([]string{
		`{"type":"user","timestamp":"t1","message":{"content":"\n\n<pasted_content id=\"d783\">\n加载更多反复？\n\n[手机附件]\n- 图片: /x/img.jpg\n</pasted_content id=\"d783\">\n"}}`,
		`{"type":"attachment","timestamp":"t2","attachment":{"type":"queued_command","commandMode":"prompt","prompt":"<pasted_content id=\"a1\">\nmid-turn\nline2\n</pasted_content id=\"a1\">"}}`,
		`{"type":"user","timestamp":"t3","message":{"content":"<system-reminder>harness</system-reminder>"}}`,
	}, "\n"))
	msgs := parseClaudeTranscript(data, 100)
	if len(msgs) != 2 {
		t.Fatalf("want 2 user messages, got %d: %+v", len(msgs), msgs)
	}
	if msgs[0].Text != "加载更多反复？\n\n[手机附件]\n- 图片: /x/img.jpg" || msgs[1].Text != "mid-turn\nline2" {
		t.Fatalf("unwrapped wrong: %q / %q", msgs[0].Text, msgs[1].Text)
	}
}

// After a compaction the newest reply's usage still counts the old history:
// context is withheld (pending) until the next reply reports it.
func TestClaudeCompactionWithholdsStaleContext(t *testing.T) {
	tr := &transcript{}
	tr.feedLine([]byte(`{"type":"assistant","timestamp":"t1","message":{"id":"a1","model":"claude-opus-5-5","content":"x","usage":{"input_tokens":2,"cache_creation_input_tokens":1000,"cache_read_input_tokens":919000,"output_tokens":5}}}`))
	if tr.usage.Context != 920002 || tr.usage.ContextPending {
		t.Fatalf("before: %+v", tr.usage)
	}
	tr.feedLine([]byte(`{"type":"system","subtype":"compact_boundary","timestamp":"t2","compactMetadata":{"trigger":"auto"}}`))
	if tr.usage.Context != 0 || !tr.usage.ContextPending {
		t.Fatalf("after compaction: %+v", tr.usage)
	}
	tr.feedLine([]byte(`{"type":"assistant","timestamp":"t3","message":{"id":"a2","model":"claude-opus-5-5","content":"y","usage":{"input_tokens":2,"cache_creation_input_tokens":500,"cache_read_input_tokens":90000,"output_tokens":5}}}`))
	if tr.usage.Context != 90502 || tr.usage.ContextPending {
		t.Fatalf("after the next reply: %+v", tr.usage)
	}
}

// 在终端中打开: a session no tmux client shows (a phone-started one in its own
// detached tmux session) is marked detached; once a client attaches it is not.
func TestSessionFocusMarksDetachedTmuxSession(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	socket := filepath.Join(t.TempDir(), "s")
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "lonely", "cat").CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s", out)
	}
	defer exec.Command("tmux", "-S", socket, "kill-server").Run()
	e := attentionEntry{TmuxSocket: socket, TmuxSession: "lonely"}
	if states := attachedTmuxSessions(socket); states["lonely"] {
		t.Fatalf("new session must start detached: %#v", states)
	}
	if got := sessionFocus("s1", e); !reflect.DeepEqual(got, map[string]any{"session_id": "s1", "detached": true, "tmux_session": "lonely"}) {
		t.Fatalf("detached focus: %#v", got)
	}
	// a control-mode client counts as attached, like WezTerm's tmux client
	client := exec.Command("tmux", "-S", socket, "-C", "attach", "-t", "lonely")
	stdin, _ := client.StdinPipe()
	if err := client.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stdin.Close(); _ = client.Wait() }()
	deadline := time.Now().Add(3 * time.Second)
	for !tmuxSessionAttached(socket, "lonely") && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if states := attachedTmuxSessions(socket); !states["lonely"] {
		t.Fatalf("control client must mark the session attached: %#v", states)
	}
	if got := sessionFocus("s1", e); !reflect.DeepEqual(got, map[string]any{"session_id": "s1"}) {
		t.Fatalf("attached focus: %#v", got)
	}
}
