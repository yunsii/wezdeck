package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type windowPane struct {
	ID      string `json:"id"`
	Command string `json:"command"`
	Session string `json:"session,omitempty"`
	Agent   bool   `json:"agent"`
}

type managedWindow struct {
	Socket   string       `json:"socket"`
	ID       string       `json:"id"`
	Session  string       `json:"tmux_session"`
	Name     string       `json:"name"`
	Root     string       `json:"root"`
	Repo     string       `json:"repo"`
	Worktree string       `json:"worktree"`
	Active   bool         `json:"active"`
	Panes    []windowPane `json:"panes"`
}

func managedWindows() ([]managedWindow, error) {
	sockets := map[string]bool{}
	if os.Getenv("WEZDECK_TEST_STACK_DIR") == "" {
		if out, err := tmux.Command("", "display-message", "-p", "#{socket_path}").Output(); err == nil {
			sockets[strings.TrimSpace(string(out))] = true
		}
	}
	active, _, _ := attention.Read()
	byPane := map[string]string{}
	for id, entry := range active {
		if entry.TmuxSocket != "" && entry.TmuxPane != "" {
			sockets[entry.TmuxSocket] = true
			byPane[entry.TmuxSocket+"|"+entry.TmuxPane] = id
		}
	}
	windows := []managedWindow{}
	repoCache := map[string][2]string{}
	for socket := range sockets {
		if socket == "" {
			continue
		}
		out, err := tmux.Command(socket, "list-windows", "-a", "-F",
			"#{session_name}\t#{@wezterm_session_role}\t#{window_id}\t#{window_name}\t#{window_active}\t#{@wezterm_window_root}\t#{pane_current_path}").Output()
		if err != nil {
			continue
		}
		paneOut, err := tmux.Command(socket, "list-panes", "-a", "-F",
			"#{window_id}\t#{pane_id}\t#{pane_current_command}\t#{@wezterm_pane_role}\t#{@wezdeck_web_agent_pane}").Output()
		if err != nil {
			continue
		}
		panesByWindow := map[string][]windowPane{}
		for _, paneLine := range strings.Split(strings.TrimRight(string(paneOut), "\r\n"), "\n") {
			p := strings.SplitN(paneLine, "\t", 5)
			if len(p) != 5 {
				continue
			}
			panesByWindow[p[0]] = append(panesByWindow[p[0]], windowPane{
				ID: p[1], Command: p[2], Session: byPane[socket+"|"+p[1]],
				Agent: strings.HasPrefix(p[3], "agent-cli:") || p[4] == "1",
			})
		}
		for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			parts := strings.SplitN(line, "\t", 7)
			if len(parts) != 7 || (parts[1] != "managed" && parts[1] != "default" && !strings.HasPrefix(parts[0], "wezterm_")) {
				continue
			}
			root := parts[5]
			if root == "" {
				root = parts[6]
			}
			if !filepath.IsAbs(root) {
				continue
			}
			panes := panesByWindow[parts[2]]
			if len(panes) == 0 {
				continue
			}
			meta, ok := repoCache[root]
			if !ok {
				repo, _, worktree := gitRepoMeta(root)
				meta = [2]string{repo, worktree}
				repoCache[root] = meta
			}
			windows = append(windows, managedWindow{Socket: socket, ID: parts[2], Session: parts[0], Name: parts[3], Root: root, Repo: meta[0], Worktree: meta[1], Active: parts[4] == "1", Panes: panes})
		}
	}
	sort.Slice(windows, func(i, j int) bool {
		if windows[i].Repo != windows[j].Repo {
			return windows[i].Repo < windows[j].Repo
		}
		if windows[i].Worktree != windows[j].Worktree {
			return windows[i].Worktree < windows[j].Worktree
		}
		return windows[i].ID < windows[j].ID
	})
	return windows, nil
}

func manageWindow(args json.RawMessage) (any, error) {
	var request struct {
		Action  string `json:"action"`
		Socket  string `json:"socket"`
		Window  string `json:"window"`
		Name    string `json:"name"`
		Confirm bool   `json:"confirm"`
	}
	if json.Unmarshal(args, &request) != nil || request.Socket == "" || request.Window == "" {
		return nil, errors.New("invalid window request")
	}
	windows, err := managedWindows()
	if err != nil {
		return nil, err
	}
	var target *managedWindow
	for i := range windows {
		if windows[i].Socket == request.Socket && windows[i].ID == request.Window {
			target = &windows[i]
			break
		}
	}
	if target == nil {
		return nil, errors.New("window no longer exists")
	}
	switch request.Action {
	case "create":
		shell := os.Getenv("SHELL")
		if shell == "" || !filepath.IsAbs(shell) {
			shell = "/bin/bash"
		}
		out, err := tmux.Command(target.Socket, "new-window", "-d", "-P", "-F", "#{window_id}", "-t", target.Session+":", "-c", target.Root, shell, "-l").Output()
		if err != nil {
			return nil, err
		}
		id := strings.TrimSpace(string(out))
		_ = tmux.Command(target.Socket, "set-window-option", "-t", id, "@wezterm_window_root", target.Root).Run()
		_ = tmux.Command(target.Socket, "set-window-option", "-t", id, "@wezterm_window_role", "shell").Run()
		return map[string]any{"window": id}, nil
	case "rename":
		name := strings.TrimSpace(request.Name)
		if len([]rune(name)) == 0 || len([]rune(name)) > 60 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
			return nil, errors.New("invalid window name")
		}
		if err := tmux.Command(target.Socket, "rename-window", "-t", target.ID, name).Run(); err != nil {
			return nil, err
		}
		return map[string]any{"window": target.ID}, nil
	case "close":
		if !request.Confirm {
			return nil, errors.New("window close requires confirmation")
		}
		for _, pane := range target.Panes {
			if pane.Session != "" || pane.Agent || !shellWindowCommand(pane.Command) {
				return nil, errors.New("window has an Agent or running command; close its session first")
			}
		}
		if err := tmux.Command(target.Socket, "kill-window", "-t", target.ID).Run(); err != nil {
			return nil, err
		}
		return map[string]any{"closed": true}, nil
	default:
		return nil, errors.New("unknown window action")
	}
}

func shellWindowCommand(command string) bool {
	switch command {
	case "bash", "zsh", "sh", "fish":
		return true
	}
	return false
}
