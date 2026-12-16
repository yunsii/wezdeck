package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type sessionRelayRecord struct {
	Target  string `json:"target,omitempty"`
	Socket  string `json:"socket"`
	Pane    string `json:"pane"`
	Profile string `json:"profile"`
	Cwd     string `json:"cwd"`
}

type sessionRelayFile struct {
	Relays map[string]sessionRelayRecord `json:"relays"`
}

func sessionRelaysPath() string {
	if path := os.Getenv("WEZDECK_SESSION_RELAYS_FILE"); path != "" {
		return path
	}
	state := os.Getenv("XDG_STATE_HOME")
	if state == "" {
		home, _ := os.UserHomeDir()
		state = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(state, "wezdeck", "session-relays.json")
}

func readSessionRelays() (sessionRelayFile, error) {
	doc := sessionRelayFile{Relays: map[string]sessionRelayRecord{}}
	body, err := os.ReadFile(sessionRelaysPath())
	if errors.Is(err, os.ErrNotExist) {
		return doc, nil
	}
	if err != nil {
		return doc, err
	}
	if err := json.Unmarshal(body, &doc); err != nil || doc.Relays == nil {
		return doc, errors.New("session relay state is invalid")
	}
	return doc, nil
}

func writeSessionRelays(doc sessionRelayFile) error {
	path := sessionRelaysPath()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	body, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".session-relays-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err := f.Chmod(0600); err != nil {
		_ = f.Close()
		return err
	}
	if _, err := f.Write(body); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func sessionCLIEntry(id string) (catalogEntry, error) {
	previous := readCatalogDisk(catalogPath()).Entries
	home, err := os.UserHomeDir()
	if err != nil {
		return catalogEntry{}, err
	}
	var found catalogEntry
	for _, entry := range buildCatalog(home, previous) {
		if entry.ID == id {
			if found.ID != "" && (found.Profile != entry.Profile || found.Cwd != entry.Cwd) {
				return catalogEntry{}, errors.New("session ID belongs to multiple conversations")
			}
			found = entry
		}
	}
	if found.ID == "" {
		return catalogEntry{}, errors.New("session transcript was not found")
	}
	return found, catalogEntryValid(found)
}

func sessionCLILive(id, cwd, profile string) (attention.Entry, bool, error) {
	live, err := liveSessions()
	if errors.Is(err, os.ErrNotExist) {
		return attention.Entry{}, false, nil
	}
	if err != nil {
		return attention.Entry{}, false, err
	}
	entry, ok := live[id]
	return entry, ok && historyTargetOpen(id, cwd, profile, live), nil
}

func sessionCLIExistingRelay(id string, record sessionRelayRecord) (string, string, bool) {
	if record.Pane == "" || record.Socket == "" {
		return "", "", false
	}
	out, err := tmux.Command(record.Socket, "display-message", "-p", "-t", record.Pane,
		"#{pane_current_path}\t#{@wezdeck_relay_from}").Output()
	if err != nil {
		return "", "", false
	}
	parts := strings.SplitN(strings.TrimSpace(string(out)), "\t", 2)
	if len(parts) != 2 || parts[0] != record.Cwd || parts[1] != id {
		return "", "", false
	}
	e := attention.Entry{TmuxSocket: record.Socket, TmuxPane: record.Pane}
	_, _, cmd, _, profile, alive := paneState(e)
	if !alive || profile != record.Profile || !isAgentPane(cmd, e) {
		return "", "", false
	}
	if record.Target != "" {
		pinned, err := tmux.Command(record.Socket, "display-message", "-p", "-t", record.Pane, "#{@wezterm_agent_session_id}").Output()
		if err != nil || strings.TrimSpace(string(pinned)) != record.Target {
			return "", "", false
		}
	}
	return record.Socket, record.Pane, true
}

func sessionCLIStartRelay(entry catalogEntry) (sessionRelayRecord, error) {
	live, err := liveSessions()
	if errors.Is(err, os.ErrNotExist) {
		live = map[string]attention.Entry{}
	} else if err != nil {
		return sessionRelayRecord{}, err
	}
	anchor, anchored := catalogAnchor(entry, live)
	socket := catalogDefaultSocket()
	if anchored {
		socket = anchor.TmuxSocket
	}
	launcher := filepath.Join(wezrepo.Root(), "scripts", "runtime", "agent-launcher.sh")
	if testLauncher := os.Getenv("WEZDECK_SESSION_RELAY_LAUNCHER"); testLauncher != "" {
		launcher = testLauncher
	}
	if _, err := os.Stat(launcher); err != nil {
		return sessionRelayRecord{}, fmt.Errorf("managed agent launcher unavailable: %w", err)
	}
	name := filepath.Base(entry.Worktree) + "-relay"
	argv := []string{"new-session", "-d", "-P", "-F", "#{pane_id}", "-s", "wezdeck_recovered_" + newDiagID(),
		"-n", name, "-c", entry.Cwd, "-e", "WEZDECK_FORCE_FRESH_SESSION=1", "bash", launcher, entry.Profile}
	if anchored {
		out, err := tmux.Command(socket, "display-message", "-p", "-t", anchor.TmuxPane, "#{session_id}").Output()
		if err != nil {
			return sessionRelayRecord{}, err
		}
		argv = []string{"new-window", "-d", "-P", "-F", "#{pane_id}", "-t", strings.TrimSpace(string(out)) + ":",
			"-n", name, "-c", entry.Cwd, "-e", "WEZDECK_FORCE_FRESH_SESSION=1", "bash", launcher, entry.Profile}
	}
	out, err := tmux.Command(socket, argv...).CombinedOutput()
	if err != nil {
		return sessionRelayRecord{}, fmt.Errorf("start relay pane: %w: %s", err, strings.TrimSpace(string(out)))
	}
	record := sessionRelayRecord{Socket: socket, Pane: strings.TrimSpace(string(out)), Profile: entry.Profile, Cwd: entry.Cwd}
	if !anchored {
		session, err := tmux.Command(socket, "display-message", "-p", "-t", record.Pane, "#{session_name}").Output()
		if err == nil {
			_ = tmux.Command(socket, "set-option", "-t", strings.TrimSpace(string(session)), "@wezterm_session_role", "managed").Run()
			_ = tmux.Command(socket, "set-option", "-t", strings.TrimSpace(string(session)), "@wezterm_workspace", "work").Run()
		}
	}
	_ = tmux.Command(socket, "set-window-option", "-t", record.Pane, "@wezterm_window_root", entry.Worktree).Run()
	_ = tmux.Command(socket, "set-window-option", "-t", record.Pane, "@wezterm_window_role", "managed_primary").Run()
	_ = tmux.Command(socket, "set-window-option", "-t", record.Pane, "@wezterm_window_primary_pane", record.Pane).Run()
	_ = tmux.Command(socket, "set-option", "-p", "-t", record.Pane, "@wezdeck_relay_from", entry.ID).Run()
	_ = tmux.Command(socket, "set-option", "-p", "-t", record.Pane, "@wezterm_pane_role", "agent-cli:"+entry.Profile).Run()
	_ = tmux.Command(socket, "set-window-option", "-t", record.Pane, "@wezterm_window_agent_profile", entry.Profile).Run()
	return record, nil
}

func sessionCLIRestoreSnapshot() error {
	if os.Getenv("WSL_DISTRO_NAME") == "" {
		return nil
	}
	snapshot := os.Getenv("WEZDECK_TMUX_SESSIONS_FILE")
	if snapshot == "" {
		state := os.Getenv("XDG_STATE_HOME")
		if state == "" {
			home, _ := os.UserHomeDir()
			state = filepath.Join(home, ".local", "state")
		}
		snapshot = filepath.Join(state, "wezterm-runtime", "state", "tmux-sessions.json")
	}
	if _, err := os.Stat(snapshot); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	script := filepath.Join(wezrepo.Root(), "scripts", "runtime", "tmux-session-persist.sh")
	if _, err := os.Stat(script); err != nil {
		return err
	}
	cmd := exec.Command("bash", script, "restore")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("restore managed tmux sessions: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// sessionCLIChat: the Web row, its URL and the copied relay command name a
// WezDeck session after its first chat; like Web `o` (resolveWDSessionArgs),
// that stands for the chat its pane runs now. Without this, a session past
// /new looked like a lost chat and the relay started a second Agent.
func sessionCLIChat(id string) string {
	s, _, err := readSessionStore(sessionStorePath())
	if err != nil || s == nil {
		return id
	}
	ws := s.Sessions[id]
	if ws == nil || ws.current() == nil || ws.current().AgentID == id {
		return id
	}
	hostlog.Logf("session_cli", "action=resolve id=%s chat=%s", id, ws.current().AgentID)
	return ws.current().AgentID
}

func sessionCLIRelay(id string) (string, string, string, error) {
	id = sessionCLIChat(id)
	entry, err := sessionCLIEntry(id)
	if err != nil {
		return "", "", "", err
	}
	if err := sessionCLIRestoreSnapshot(); err != nil {
		return "", "", "", err
	}
	unlock, err := lockSessionWorktree(entry.Worktree)
	if err != nil {
		return "", "", "", err
	}
	defer unlock()
	doc, err := readSessionRelays()
	if err != nil {
		return "", "", "", err
	}
	if prior, ok := doc.Relays[id]; ok {
		if socket, pane, alive := sessionCLIExistingRelay(id, prior); alive {
			hostlog.Logf("session_cli", "action=relay outcome=prior id=%s target=%s pane=%s", id, prior.Target, pane)
			return socket, pane, prior.Target, nil
		}
		if prior.Target != "" {
			target, err := sessionCLIEntry(prior.Target)
			if err != nil || target.Profile != entry.Profile || target.Cwd != entry.Cwd {
				return "", "", "", errors.New("previous relay is unavailable; original session was left unchanged")
			}
			live, liveErr := liveSessions()
			if errors.Is(liveErr, os.ErrNotExist) {
				live = map[string]attention.Entry{}
			} else if liveErr != nil {
				return "", "", "", liveErr
			}
			reopenSocket := catalogDefaultSocket()
			if anchor, ok := catalogAnchor(target, live); ok {
				reopenSocket = anchor.TmuxSocket
			}
			pane, err := openCatalogEntry(target)
			if err != nil {
				return "", "", "", err
			}
			_ = tmux.Command(reopenSocket, "set-option", "-p", "-t", pane, "@wezdeck_relay_from", id).Run()
			prior.Socket, prior.Pane = reopenSocket, pane
			doc.Relays[id] = prior
			if err := writeSessionRelays(doc); err != nil {
				return "", "", "", err
			}
			hostlog.Logf("session_cli", "action=relay outcome=reopened id=%s target=%s pane=%s", id, prior.Target, pane)
			return reopenSocket, pane, prior.Target, nil
		}
		if _, err := tmux.Command(prior.Socket, "display-message", "-p", "-t", prior.Pane, "#{pane_id}").Output(); err == nil {
			return "", "", "", errors.New("previous relay is incomplete; inspect its pane before retrying")
		}
		delete(doc.Relays, id)
		if err := writeSessionRelays(doc); err != nil {
			return "", "", "", err
		}
	}
	if live, ok, err := sessionCLILive(id, entry.Cwd, entry.Profile); err != nil {
		return "", "", "", err
	} else if ok {
		hostlog.Logf("session_cli", "action=relay outcome=existing id=%s pane=%s", id, live.TmuxPane)
		return live.TmuxSocket, live.TmuxPane, id, nil
	}
	if err := validateNewSessionAgent(entry.Profile, false); err != nil {
		return "", "", "", err
	}
	record, err := sessionCLIStartRelay(entry)
	if err != nil {
		return "", "", "", err
	}
	doc.Relays[id] = record
	if err := writeSessionRelays(doc); err != nil {
		return "", "", "", err
	}
	if err := waitAgentReady(record.Socket, record.Pane, 90*time.Second); err != nil {
		return "", "", "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	if err := clearWorkspaceTrust(ctx, id, record.Socket, record.Pane, false); err != nil {
		return "", "", "", err
	}
	brief := buildHandoffBriefWithCwd(attention.Entry{SessionID: id, AgentName: entry.Title, GitBranch: ""},
		entry.Path, entry.Agent, entry.Agent, "", entry.Cwd)
	if err := pasteToPane(record.Socket, record.Pane, brief); err != nil {
		return "", "", "", err
	}
	target := waitHandoffSessionID(attention.Entry{TmuxSocket: record.Socket, TmuxPane: record.Pane}, id, entry.Agent, 60*time.Second)
	if target == "" {
		return "", "", "", fmt.Errorf("relay pane %s started, but its new session ID was not observed", record.Pane)
	}
	record.Target = target
	doc.Relays[id] = record
	if err := writeSessionRelays(doc); err != nil {
		return "", "", "", err
	}
	hostlog.Logf("session_cli", "action=relay outcome=created id=%s target=%s pane=%s", id, target, record.Pane)
	return record.Socket, record.Pane, target, nil
}

func runSessionCLI(args []string) error {
	if len(args) > 0 && (args[0] == "spawn" || args[0] == "group") {
		// an agent reads these commands' output: rows go to relay.log only
		defer hostlog.Init()()
		hostlog.SetRelay(func(event, format string, a ...any) {
			hostlog.WriteKept(hostlog.Line(event, format, a...))
		})
		defer hostlog.SetRelay(nil)
		switch args[0] {
		case "spawn":
			return runSessionSpawn(args[1:], os.Stdin, os.Stdout)
		case "group":
			return runSessionGroup(args[1:], os.Stdout)
		}
	}
	here := len(args) == 3 && args[1] == "--here"
	if here {
		args = []string{args[0], args[2]}
	}
	if len(args) != 2 || args[0] != "relay" || !attention.SessionIDPattern.MatchString(args[1]) {
		return errors.New("usage: wezdeck session relay [--here] SESSION_ID")
	}
	started := time.Now()
	socket, pane, target, err := sessionCLIRelay(args[1])
	if err != nil {
		hostlog.Logf("session_cli", "action=relay outcome=failed id=%s ms=%d error=%q", args[1], time.Since(started).Milliseconds(), err)
		return err
	}
	hostlog.Logf("session_cli", "action=relay outcome=ready id=%s target=%s pane=%s ms=%d", args[1], target, pane, time.Since(started).Milliseconds())
	name, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{session_name}").Output()
	if err != nil {
		return err
	}
	if out, err := tmux.Command(socket, "select-window", "-t", pane).CombinedOutput(); err != nil {
		return fmt.Errorf("select relay window: %w: %s", err, strings.TrimSpace(string(out)))
	}
	_ = tmux.Command(socket, "select-pane", "-t", pane).Run()
	if os.Getenv("TMUX") == "" && !here {
		// Like Web `o`: the selected terminal app shows the pane, whatever
		// terminal ran this command; --here attaches in place instead.
		client, err := sessionCLIOpenTerminal(socket, pane)
		if err == nil {
			hostlog.Logf("session_cli", "action=open outcome=dispatched client=%s pane=%s", client, pane)
			fmt.Fprintf(os.Stderr, "wezdeck: session %s opened in %s\n", target, client)
			return nil
		}
		hostlog.Logf("session_cli", "action=open outcome=failed pane=%s error=%q", pane, err)
		fmt.Fprintf(os.Stderr, "wezdeck: could not open the selected terminal (%v); attaching here\n", err)
	}
	fmt.Fprintf(os.Stderr, "wezdeck: session %s in %s\n", target, pane)
	var cmd *exec.Cmd
	if os.Getenv("TMUX") != "" {
		cmd = tmux.Command(socket, "switch-client", "-t", pane)
	} else {
		cmd = tmux.Command(socket, "attach-session", "-t", strings.TrimSpace(string(name)))
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

// sessionCLIOpenTerminal starts the selected terminal app on the pane the
// way the Windows Runtime does for Web `o`: wezdeck-terminal describes the
// launch, and the app starts detached so this command can return.
func sessionCLIOpenTerminal(socket, pane string) (string, error) {
	script := os.Getenv("WEZDECK_SESSION_TERMINAL")
	if script == "" {
		script = filepath.Join(wezrepo.Root(), "scripts", "runtime", "cli", "wezdeck-terminal")
	}
	argv := []string{"--describe-launch", pane}
	if socket != "" {
		argv = append(argv, socket)
	}
	var stderr strings.Builder
	describe := exec.Command(script, argv...)
	describe.Stderr = &stderr
	out, err := describe.Output()
	if err != nil {
		return "", fmt.Errorf("%s", firstNonEmpty(strings.TrimSpace(stderr.String()), err.Error()))
	}
	var launch struct {
		Exe  string   `json:"exe"`
		Args []string `json:"args"`
	}
	if err := json.Unmarshal(out, &launch); err != nil || launch.Exe == "" {
		return "", errors.New("terminal launcher returned no command")
	}
	exe := launch.Exe
	if strings.Contains(exe, `\`) {
		if unix, err := exec.Command("wslpath", "-u", exe).Output(); err == nil {
			exe = strings.TrimSpace(string(unix))
		}
	}
	cmd := exec.Command(exe, launch.Args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return "", err
	}
	_ = cmd.Process.Release()
	return strings.TrimSuffix(filepath.Base(exe), filepath.Ext(exe)), nil
}
