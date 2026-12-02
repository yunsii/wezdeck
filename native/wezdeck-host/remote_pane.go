package main

// tmux pane helpers shared by sessions / writes / handoff: cwd, command,
// index, managed agent profile, alive.

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type tmuxPaneSnap struct {
	id               string
	session          string
	cwd              string
	cmd              string
	index            int
	profile          string
	interrupt        string
	agentSessionID   string
	pid              int
	attached         bool
	windowActivity   int64 // unix ms
	windowName       string
	debugUnavailable bool
	permission       string // @wezdeck_agent_permission_profile (agent-launcher.sh)
}

// paneField: a trimmed tab-separated field, "" when absent.
func paneField(parts []string, i int) string {
	if len(parts) > i {
		return strings.TrimSpace(parts[i])
	}
	return ""
}

const attentionPathCacheTTL = 60 * time.Second

var (
	attentionPathMu      sync.Mutex
	attentionPathCached  string
	attentionPathChecked time.Time
	attentionGlobFunc    = filepath.Glob
)

func resolveDefaultAttentionFile() string {
	attentionPathMu.Lock()
	if attentionPathCached != "" && time.Since(attentionPathChecked) < attentionPathCacheTTL {
		p := attentionPathCached
		attentionPathMu.Unlock()
		return p
	}
	attentionPathMu.Unlock()

	resolved := ""
	if matches, _ := attentionGlobFunc("/mnt/c/Users/*/AppData/Local/wezterm-runtime/state/agent-attention/attention.json"); len(matches) > 0 {
		resolved = matches[0]
	} else {
		home, _ := os.UserHomeDir()
		resolved = filepath.Join(home, ".local/state/wezterm-runtime/state/agent-attention/attention.json")
	}

	attentionPathMu.Lock()
	attentionPathCached = resolved
	attentionPathChecked = time.Now()
	attentionPathMu.Unlock()
	return resolved
}

// snapshotTmuxPanes reads each socket with one `tmux list-panes -a` call.
func snapshotTmuxPanes(sockets map[string]bool) map[string]tmuxPaneSnap {
	out := map[string]tmuxPaneSnap{}
	for socket := range sockets {
		if isKnownDeadTmuxSocket(socket) {
			continue
		}
		cmd := tmuxCmd(socket, "list-panes", "-a", "-F",
			"#{pane_id}\t#{session_name}\t#{pane_current_path}\t#{pane_current_command}\t#{pane_index}\t#{@wezterm_agent_profile}\t#{@wezterm_window_agent_profile}\t#{@wezterm_pane_role}\t#{@wezdeck_interrupted_turn}\t#{@wezterm_agent_session_id}\t#{pane_pid}\t#{session_attached}\t#{window_activity}\t#{window_name}\t#{@wezdeck_debug_unavailable}\t#{@wezdeck_agent_permission_profile}")
		var stderr strings.Builder
		cmd.Stderr = &stderr
		raw, err := cmd.Output()
		if err != nil {
			// every pane on this socket drops out of the list for
			// deadSocketTTL: record why (a transient failure is not a
			// dead server)
			relayLogf("tmux_socket", "outcome=marked_dead socket=%s err=%q stderr=%q",
				socket, err.Error(), strings.TrimSpace(stderr.String()))
			markDeadTmuxSocket(socket)
			continue
		}
		clearDeadTmuxSocket(socket)
		for _, line := range strings.Split(strings.TrimRight(string(raw), "\r\n"), "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "\t", 15)
			if len(parts) < 5 || parts[0] == "" {
				continue
			}
			index, _ := strconv.Atoi(parts[4])
			paneProfile, windowProfile, role, interrupt, sid, windowName := "", "", "", "", "", ""
			var pid int
			var attached bool
			var winAct int64
			if len(parts) > 5 {
				paneProfile = normalizeAgentProfile(parts[5])
			}
			if len(parts) > 6 {
				windowProfile = normalizeAgentProfile(parts[6])
			}
			if len(parts) > 7 {
				role = parts[7]
			}
			if len(parts) > 8 {
				interrupt = parts[8]
			}
			if len(parts) > 9 {
				sid = strings.TrimSpace(parts[9])
			}
			if len(parts) > 10 {
				pid, _ = strconv.Atoi(strings.TrimSpace(parts[10]))
			}
			if len(parts) > 11 {
				attached = strings.TrimSpace(parts[11]) != "0"
			}
			if len(parts) > 12 {
				if v, err := strconv.ParseInt(strings.TrimSpace(parts[12]), 10, 64); err == nil && v > 0 {
					winAct = v * 1000
				}
			}
			if len(parts) > 13 {
				windowName = parts[13]
			}
			out[socket+"|"+parts[0]] = tmuxPaneSnap{
				id:               parts[0],
				session:          parts[1],
				cwd:              parts[2],
				cmd:              parts[3],
				index:            index,
				profile:          pickManagedAgentProfile(paneProfile, windowProfile, role),
				interrupt:        interrupt,
				agentSessionID:   sid,
				pid:              pid,
				attached:         attached,
				windowActivity:   winAct,
				windowName:       windowName,
				debugUnavailable: len(parts) > 14 && parts[14] == "1",
				permission:       paneField(parts, 15),
			}
		}
	}
	return out
}

func agentSessionPinsFromSnap(snap map[string]tmuxPaneSnap) map[string]attentionEntry {
	out := map[string]attentionEntry{}
	keys := make([]string, 0, len(snap))
	for key := range snap {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		p := snap[key]
		if !sessionIDPattern.MatchString(p.agentSessionID) {
			continue
		}
		if prior, ok := out[p.agentSessionID]; ok {
			old := snap[prior.TmuxSocket+"|"+prior.TmuxPane]
			if !p.debugUnavailable && old.debugUnavailable ||
				p.debugUnavailable == old.debugUnavailable && (p.profile == "" || old.profile != "") {
				continue
			}
		}
		socket, _, _ := strings.Cut(key, "|")
		e := attentionEntry{
			SessionID:   p.agentSessionID,
			TmuxSocket:  socket,
			TmuxSession: p.session,
			TmuxPane:    p.id,
			Status:      "idle",
		}
		if !isAgentPaneSnap(p, e) {
			continue
		}
		out[p.agentSessionID] = e
	}
	return out
}

func tmuxCmd(socket string, args ...string) *exec.Cmd {
	full := args
	if socket != "" {
		full = append([]string{"-S", socket}, args...)
	}
	return exec.Command("tmux", full...)
}

// A managed Agy pane may report its launcher shell while agy runs below it.
func paneHasProcess(e attentionEntry, name string) bool {
	return paneHasDescendant(e.TmuxSocket, e.TmuxPane, func(comm string) bool { return comm == name })
}

func paneHasAgentProcess(socket, pane string) bool {
	return paneHasDescendant(socket, pane, func(comm string) bool { return agentCommands[comm] })
}

// paneHasLauncherProcess reports whether a pane is still booting a managed
// agent through primary-pane-wrapper / agent-launcher / agent-resume (before
// the agent binary execs). Keeps a fresh pending-* card alive during respawn.
func paneHasLauncherProcess(e attentionEntry) bool {
	if e.TmuxPane == "" {
		return false
	}
	return paneDescendantArgs(e.TmuxSocket, e.TmuxPane, func(comm string) bool {
		return comm == "bash" || comm == "sh"
	}) != nil && paneHasLauncherArg(e.TmuxSocket, e.TmuxPane)
}

func paneHasLauncherProcessSnap(p tmuxPaneSnap) bool {
	if p.pid <= 0 {
		return false
	}
	return paneDescendantArgsFromPID(p.pid, func(comm string) bool {
		return comm == "bash" || comm == "sh"
	}) != nil && paneHasLauncherArgFromPID(p.pid)
}

func paneHasLauncherArg(socket, pane string) bool {
	out, err := tmuxCmd(socket, "display-message", "-p", "-t", pane, "#{pane_pid}").Output()
	if err != nil {
		return false
	}
	root, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || root <= 0 {
		return false
	}
	return paneHasLauncherArgFromPID(root)
}

func paneHasLauncherArgFromPID(root int) bool {
	if root <= 0 {
		return false
	}
	pids := []int{root}
	for i := 0; i < len(pids) && i < 64; i++ {
		pid := pids[i]
		if raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid)); err == nil {
			cmd := strings.ReplaceAll(string(raw), "\x00", " ")
			if strings.Contains(cmd, "agent-launcher.sh") ||
				strings.Contains(cmd, "agent-resume.sh") ||
				strings.Contains(cmd, "primary-pane-wrapper.sh") {
				return true
			}
		}
		children, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%d/children", pid, pid))
		if err != nil {
			continue
		}
		for _, child := range strings.Fields(string(children)) {
			if next, err := strconv.Atoi(child); err == nil && next > 0 {
				pids = append(pids, next)
			}
		}
	}
	return false
}

// isAgentPane: true when the pane still hosts an agent TUI. Grok is started
// under grok-focus-filter.py, so pane_current_command is often "python3"
// while grok.real is the child; managed Agy panes often report "bash" while
// agy runs below it.
func isAgentPane(cmd string, e attentionEntry) bool {
	if agentCommands[cmd] {
		return true
	}
	if cmd == "bash" || cmd == "zsh" || cmd == "sh" {
		return paneHasProcess(e, "agy")
	}
	if cmd != "python3" {
		return false
	}
	if strings.EqualFold(e.AgentName, "grok") {
		return true
	}
	if _, agent := findTranscript(e.SessionID); agent == "grok" {
		return true
	}
	return false
}

// isAgentPaneSnap checks the same invariant as isAgentPane using the already-
// fetched pane_pid from snapshotTmuxPanes so hot polls avoid per-pane tmux forks.
func isAgentPaneSnap(p tmuxPaneSnap, e attentionEntry) bool {
	if agentCommands[p.cmd] {
		return true
	}
	if p.cmd == "bash" || p.cmd == "zsh" || p.cmd == "sh" {
		if p.pid > 0 {
			return paneDescendantArgsFromPID(p.pid, func(comm string) bool { return comm == "agy" }) != nil
		}
		return paneHasProcess(e, "agy")
	}
	if p.cmd != "python3" {
		return false
	}
	if strings.EqualFold(e.AgentName, "grok") {
		return true
	}
	if _, agent := findTranscript(e.SessionID); agent == "grok" {
		return true
	}
	return false
}

// recentPaneMeta collects the newest non-empty tmux/git metadata per pane from
// recent[] so a newer phantom cleared_to stub keeps TmuxSession/WindowName/Branch.
func recentPaneMeta(recent []recentEntry) map[string]attentionEntry {
	meta := map[string]attentionEntry{}
	for _, r := range recent {
		key := r.TmuxSocket + "|" + r.TmuxPane
		if r.TmuxPane == "" || r.TmuxSession == "" {
			continue
		}
		if _, ok := meta[key]; !ok {
			meta[key] = r.attentionEntry
		}
	}
	return meta
}

func backfillRecentPaneMeta(e *attentionEntry, meta map[string]attentionEntry, key string) {
	m, ok := meta[key]
	if !ok {
		return
	}
	if e.TmuxSession == "" {
		e.TmuxSession = m.TmuxSession
	}
	if e.WindowName == "" {
		e.WindowName = m.WindowName
	}
	if e.GitBranch == "" {
		e.GitBranch = m.GitBranch
	}
}

// paneAgentFamily resolves the live agent family from pane command, managed
// profile, or wrapped Agy descendant process.
func paneAgentFamily(e attentionEntry, cmd, profile string) string {
	if agentCommands[cmd] {
		return profileFamily(strings.TrimSuffix(cmd, ".real"))
	}
	if fam := profileFamily(profile); agentCommands[fam] {
		return fam
	}
	if (cmd == "bash" || cmd == "zsh" || cmd == "sh") && paneHasProcess(e, "agy") {
		return "agy"
	}
	return ""
}

// sessionAgentFamily identifies a session's agent family from its transcript,
// live pane process/profile, or attention agent_name fallback.
func sessionAgentFamily(e attentionEntry) string {
	if _, agent := findTranscript(e.SessionID); agent != "" {
		return agent
	}
	if _, _, cmd, _, profile, alive := paneState(e); alive {
		if fam := paneAgentFamily(e, cmd, profile); fam != "" {
			return fam
		}
	}
	if fam := profileFamily(strings.ToLower(strings.TrimSpace(e.AgentName))); agentCommands[fam] {
		return fam
	}
	return ""
}

func paneHasDescendant(socket, pane string, match func(string) bool) bool {
	return paneDescendantArgs(socket, pane, match) != nil
}

// paneDescendantArgs walks processes inside pane and returns the argv of the
// first matching process (from /proc/<pid>/cmdline), or nil if none matched.
func paneDescendantArgs(socket, pane string, match func(string) bool) []string {
	out, err := tmuxCmd(socket, "display-message", "-p", "-t", pane, "#{pane_pid}").Output()
	if err != nil {
		return nil
	}
	root, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || root <= 0 {
		return nil
	}
	return paneDescendantArgsFromPID(root, match)
}

func paneDescendantArgsFromPID(root int, match func(string) bool) []string {
	if root <= 0 {
		return nil
	}
	pids := []int{root}
	for i := 0; i < len(pids) && i < 64; i++ {
		pid := pids[i]
		comm, err := os.ReadFile(fmt.Sprintf("/proc/%d/comm", pid))
		if err == nil && match(strings.TrimSpace(string(comm))) {
			raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
			if err != nil {
				return []string{}
			}
			var argv []string
			for _, part := range strings.Split(string(raw), "\x00") {
				if part != "" {
					argv = append(argv, part)
				}
			}
			return argv
		}
		children, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%d/children", pid, pid))
		if err != nil {
			continue
		}
		for _, child := range strings.Fields(string(children)) {
			if next, err := strconv.Atoi(child); err == nil && next > 0 {
				pids = append(pids, next)
			}
		}
	}
	return nil
}

func paneRole(index int) string {
	if index <= 1 {
		return "primary"
	}
	return "secondary"
}

// paneState: the pane's id, cwd, current command, index, managed profile, and
// whether it exists. The display profile prefers the most specific of:
// pane role (agent-cli:claude_kimi), window sticky (@wezterm_window_agent_profile),
// and pane pin (@wezterm_agent_profile). The pane pin is often the bare family
// (claude) after agent-session-resolve normalizes; the window/role keep the
// variant (claude_kimi) the web avatar badge needs.
func paneState(e attentionEntry) (id, cwd, cmd string, index int, profile string, alive bool) {
	id, cwd, cmd, index, profile, _, alive = paneStateWithInterrupt(e)
	return
}

func paneStateWithInterrupt(e attentionEntry) (id, cwd, cmd string, index int, profile, interrupt string, alive bool) {
	if e.TmuxPane == "" {
		return "", "", "", 0, "", "", false
	}
	out, err := tmuxCmd(e.TmuxSocket, "display-message", "-p", "-t", e.TmuxPane,
		"#{pane_id}\t#{session_name}\t#{pane_current_path}\t#{pane_current_command}\t#{pane_index}\t#{@wezterm_agent_profile}\t#{@wezterm_window_agent_profile}\t#{@wezterm_pane_role}\t#{@wezdeck_interrupted_turn}").Output()
	if err != nil {
		return "", "", "", 0, "", "", false
	}
	parts := strings.SplitN(strings.TrimRight(string(out), "\r\n"), "\t", 9)
	if len(parts) < 5 || parts[0] != e.TmuxPane || (e.TmuxSession != "" && parts[1] != e.TmuxSession) {
		return "", "", "", 0, "", "", false
	}
	index, _ = strconv.Atoi(parts[4])
	paneProfile, windowProfile, paneRole := "", "", ""
	if len(parts) > 5 {
		paneProfile = normalizeAgentProfile(parts[5])
	}
	if len(parts) > 6 {
		windowProfile = normalizeAgentProfile(parts[6])
	}
	if len(parts) > 7 {
		paneRole = parts[7]
	}
	if len(parts) > 8 {
		interrupt = parts[8]
	}
	profile = pickManagedAgentProfile(paneProfile, windowProfile, paneRole)
	return parts[0], parts[2], parts[3], index, profile, interrupt, true
}

func normalizeAgentProfile(raw string) string {
	raw = strings.TrimSpace(strings.ToLower(raw))
	raw = strings.TrimSuffix(strings.TrimSuffix(raw, "-resume"), "_resume")
	raw = strings.ReplaceAll(raw, "-", "_")
	if raw == "" || raw == "default" {
		return ""
	}
	return raw
}

func profileFamily(profile string) string {
	for _, fam := range []string{"claude", "codex", "grok", "agy"} {
		if profile == fam || strings.HasPrefix(profile, fam+"_") {
			return fam
		}
	}
	return profile
}

// paneOwnsSessionAgent rejects an archived transcript from a different agent
// after a fresh cross-agent respawn. Unknown families fail open.
func paneOwnsSessionAgent(cmd, profile, archived string) bool {
	current := profileFamily(cmd)
	if !agentCommands[cmd] {
		current = profileFamily(profile)
	}
	archived = profileFamily(archived)
	return current == "" || archived == "" || !agentCommands[archived] || current == archived
}

func codexPaneUnavailable(agent, cmd string) bool {
	return strings.EqualFold(agent, "codex") && cmd != "codex"
}

// attachedTmuxSessions reads all attachment states with one call per socket.
// A nil map means unknown; callers must not mark those sessions detached.
func attachedTmuxSessions(socket string) map[string]bool {
	out, err := tmuxCmd(socket, "list-sessions", "-F", "#{session_name}\t#{session_attached}").Output()
	if err != nil {
		return nil
	}
	states := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		parts := strings.Split(line, "\t")
		if len(parts) == 2 {
			states[parts[0]] = parts[1] != "0"
		}
	}
	return states
}

// deskActivityBySession reads newest client_activity per tmux session with one
// `tmux list-clients` call per socket instead of one fork per session card.
func deskActivityBySession(socket string) map[string]int64 {
	out, err := tmuxCmd(socket, "list-clients", "-F", "#{session_name}\t#{client_activity}").Output()
	if err != nil {
		return nil
	}
	newest := map[string]int64{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		parts := strings.Split(line, "\t")
		if len(parts) != 2 {
			continue
		}
		if v, err := strconv.ParseInt(strings.TrimSpace(parts[1]), 10, 64); err == nil && v > newest[parts[0]] {
			newest[parts[0]] = v
		}
	}
	return newest
}

// pickManagedAgentProfile: among pane pin, window sticky, and agent-cli role,
// keep the most specific id in the same family (claude_kimi over claude).
func pickManagedAgentProfile(paneProfile, windowProfile, paneRole string) string {
	roleProfile := ""
	if strings.HasPrefix(paneRole, "agent-cli:") {
		roleProfile = normalizeAgentProfile(strings.TrimPrefix(paneRole, "agent-cli:"))
	}
	best := ""
	for _, cand := range []string{roleProfile, windowProfile, paneProfile} {
		if cand == "" {
			continue
		}
		if best == "" {
			best = cand
			continue
		}
		if profileFamily(cand) != profileFamily(best) {
			continue
		}
		if len(cand) > len(best) {
			best = cand
		}
	}
	return best
}

// windowActivity: last output in the session's tmux window (unix ms), 0 if unknown.
func windowActivity(e attentionEntry) int64 {
	out, err := tmuxCmd(e.TmuxSocket, "display-message", "-p", "-t", e.TmuxPane, "#{window_activity}").Output()
	if err != nil {
		return 0
	}
	v, err := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64)
	if err != nil {
		return 0
	}
	return v * 1000
}

// paneInfo: cwd and whether the pane still exists.
func paneInfo(e attentionEntry) (cwd string, alive bool) {
	_, cwd, _, _, _, alive = paneState(e)
	return cwd, alive
}

// gitRepoMeta: repo family label + main checkout root + this worktree path.
// Soft-fails fast so listSessions stays snappy when git is missing or slow.
func gitRepoMeta(cwd string) (repo, repoRoot, worktree string) {
	worktree = cwd
	if cwd == "" {
		return "", "", ""
	}
	if r, root, wt, ok := lookupGitRepoMetaCached(cwd); ok {
		return r, root, wt
	}
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", cwd, "rev-parse", "--show-toplevel", "--git-common-dir").Output()
	if err != nil {
		return filepath.Base(cwd), "", cwd
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) == 0 || lines[0] == "" {
		return filepath.Base(cwd), "", cwd
	}
	worktree = lines[0]
	repo = filepath.Base(worktree)
	if len(lines) < 2 || lines[1] == "" {
		storeGitRepoMetaCached(cwd, repo, worktree, worktree)
		return repo, worktree, worktree
	}
	common := lines[1]
	if !filepath.IsAbs(common) {
		common = filepath.Clean(filepath.Join(cwd, common))
	}
	repoRoot = mainWorktreeFromGitCommon(common)
	if repoRoot == "" {
		repoRoot = worktree
	} else {
		repo = filepath.Base(repoRoot)
	}
	storeGitRepoMetaCached(cwd, repo, repoRoot, worktree)
	return repo, repoRoot, worktree
}

// mainWorktreeFromGitCommon turns git-common-dir into the primary checkout path.
func mainWorktreeFromGitCommon(common string) string {
	clean := filepath.Clean(common)
	const marker = string(filepath.Separator) + ".git" + string(filepath.Separator) + "worktrees" + string(filepath.Separator)
	if i := strings.Index(clean, marker); i >= 0 {
		return clean[:i]
	}
	if filepath.Base(clean) == ".git" {
		return filepath.Dir(clean)
	}
	return ""
}
