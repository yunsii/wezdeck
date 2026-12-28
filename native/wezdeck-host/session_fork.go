package main

// Continue an earlier chat of a session that has moved on (after /clear): its
// pane runs another conversation and its worktree takes one agent, so the
// chat is copied into a new session with its own generated checkout. The
// running conversation and the original transcript are left alone.

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

// a long Claude transcript takes a while to replay
const forkReadyWait = 30 * time.Second

// catalogEntryCanFork: only Claude copies a conversation into another
// directory (its transcript is one file per id, looked up by directory). A chat that is itself running is
// opened, not copied.
func catalogEntryCanFork(entry catalogEntry, sessionOpen bool, live map[string]attention.Entry) bool {
	return sessionOpen && profileFamily(entry.Profile) == "claude" &&
		!historyTargetOpen(entry.ID, entry.Cwd, entry.Profile, live) &&
		validateNewSessionAgent(entry.Profile, false) == nil
}

// forkCatalogEntry returns the new chat's id and pane. Results stay unnamed: a
// failing return would blank a named pane before the clean-up below reads it,
// and `kill-window -t ""` closes the current window, someone's running agent.
func forkCatalogEntry(entry catalogEntry) (string, string, error) {
	live, err := liveSessions()
	if err != nil {
		return "", "", err
	}
	tree, err := createGroupCheckout(entry.RepoRoot, entry.Worktree, "")
	if err != nil {
		return "", "", err
	}
	keep := false
	defer func() {
		if !keep {
			discardForkCheckout(entry.RepoRoot, tree)
		}
	}()
	cwd := tree
	if rel, relErr := filepath.Rel(entry.Worktree, entry.Cwd); relErr == nil && filepath.IsLocal(rel) {
		if info, statErr := os.Stat(filepath.Join(tree, rel)); statErr == nil && info.IsDir() {
			cwd = filepath.Join(tree, rel)
		}
	}
	launcher := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-launcher.sh")
	if testLauncher := os.Getenv("WEZDECK_SESSION_SWITCH_LAUNCHER"); testLauncher != "" {
		launcher = testLauncher
	}
	id := newUUIDv4()
	transcript, err := copyClaudeConversation(entry, id, tree, cwd)
	if err != nil {
		return "", "", err
	}
	defer func() {
		if !keep {
			_ = os.Remove(transcript)
		}
	}()
	socket := catalogDefaultSocket()
	target := []string{"new-session", "-s", "wezdeck-fork-" + newDiagID()}
	if anchor, ok := catalogAnchor(entry, live); ok {
		out, err := tmux.Command(anchor.TmuxSocket, "display-message", "-p", "-t", anchor.TmuxPane, "#{session_id}").Output()
		if err != nil {
			return "", "", fmt.Errorf("session.open: source tmux session disappeared: %w", err)
		}
		socket = anchor.TmuxSocket
		target = []string{"new-window", "-t", strings.TrimSpace(string(out)) + ":"}
	}
	argv := append(target, "-d", "-P", "-F", "#{pane_id}",
		"-n", filepath.Base(tree)+"-"+entry.Profile, "-c", cwd,
		"-e", "WEZDECK_RESUME_SESSION_ID="+id,
		"-e", "WEZDECK_FORK_FROM_TREE="+entry.Worktree, "-e", "WEZDECK_WEB_AGENT_PANE=1",
		"bash", launcher, entry.Profile)
	launched := time.Now()
	out, err := tmux.Command(socket, argv...).CombinedOutput()
	if err != nil {
		return "", "", fmt.Errorf("session.open: launch failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	pane := strings.TrimSpace(string(out))
	if !strings.HasPrefix(pane, "%") {
		return "", "", fmt.Errorf("session.open: launch failed: tmux named no pane: %s", pane)
	}
	defer func() {
		if !keep {
			_ = tmux.Command(socket, "kill-window", "-t", pane).Run()
		}
	}()
	sessionName, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{session_name}").Output()
	if err != nil {
		return "", "", fmt.Errorf("session.open: %w", paneClosedError(pane, launched))
	}
	_ = tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:"+entry.Profile).Run()
	_ = tmux.Command(socket, "set-option", "-p", "-t", pane, "@wezterm_agent_profile", entry.Profile).Run()
	_ = tmux.Command(socket, "set-window-option", "-t", pane, "@wezterm_window_agent_profile", entry.Profile).Run()
	ready, err := waitAgentReadyDetailed(socket, pane, forkReadyWait)
	if err != nil {
		return "", "", fmt.Errorf("session.open: the copied conversation did not start: %w", err)
	}
	if !ready.HasAgent {
		return "", "", errors.New("session.open: the copied conversation did not start")
	}
	source := attention.Entry{TmuxSocket: socket, TmuxSession: strings.TrimSpace(string(sessionName)),
		TmuxPane: pane, AgentName: entry.Agent, GitBranch: "dev/" + filepath.Base(tree)}
	if err := recordSwitchedConversation(id, source, pane, entry.Profile); err != nil {
		return "", "", err
	}
	keep = true
	// the title and 任务轨迹 come along; both are kept per chat id
	if rec, ok := loadAutoTitles()[entry.ID]; ok {
		if err := saveAutoTitleEntryWithAction(id, rec, autoTitleCopy); err != nil {
			hostlog.Logf("session_fork", "to=%s outcome=title_failed err=%q", id, err)
		}
	}
	hostlog.Logf("session_fork", "from=%s to=%s worktree=%q ready=%s ready_ms=%d",
		entry.ID, id, tree, ready.Reason, ready.Duration.Milliseconds())
	return id, pane, nil
}

// copyClaudeConversation writes the whole transcript under the new id where
// Claude looks for this directory's conversations. Claude's own
// --fork-session writes nothing before the first message and then only what
// follows the last compaction: the page showed an empty session, and 1330
// messages would have become 5 (2026-12-25).
func copyClaudeConversation(entry catalogEntry, id, tree, cwd string) (string, error) {
	raw, err := os.ReadFile(entry.Path)
	if err != nil {
		return "", fmt.Errorf("session.open: read the conversation: %w", err)
	}
	// quotes inside message text are escaped, so only real fields match
	for _, field := range []string{"sessionId", "session_id"} {
		raw = bytes.ReplaceAll(raw, []byte(`"`+field+`":"`+entry.ID+`"`), []byte(`"`+field+`":"`+id+`"`))
	}
	// and it now belongs to the new checkout
	for _, end := range []string{`"`, `/`} {
		raw = bytes.ReplaceAll(raw, []byte(`"cwd":"`+entry.Worktree+end), []byte(`"cwd":"`+tree+end))
	}
	dir := filepath.Join(filepath.Dir(filepath.Dir(entry.Path)), nonAlnum.ReplaceAllString(cwd, "-"))
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", fmt.Errorf("session.open: copy the conversation: %w", err)
	}
	path := filepath.Join(dir, id+".jsonl")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		_ = os.Remove(path)
		return "", fmt.Errorf("session.open: copy the conversation: %w", err)
	}
	return path, nil
}

// discardForkCheckout takes back the checkout this fork just made; without
// --force, so one that somehow holds changes stays.
func discardForkCheckout(repo, tree string) {
	out, err := exec.Command("git", "-C", repo, "worktree", "remove", tree).CombinedOutput()
	if err == nil {
		out, err = exec.Command("git", "-C", repo, "branch", "-d", "dev/"+filepath.Base(tree)).CombinedOutput()
	}
	if err != nil {
		hostlog.Logf("session_fork", "worktree=%q outcome=discard_failed err=%q", tree, strings.TrimSpace(string(out)))
	}
}
