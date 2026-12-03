package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type historyCandidate struct {
	id     string
	path   string
	info   os.FileInfo
	prompt string
}

func historyForWorktree(current attention.Entry, cwd, profile string, live map[string]attention.Entry, recent []attention.Recent) []historyItem {
	home, _ := os.UserHomeDir()
	agent := sessionAgentFamily(current)
	if profile == "" {
		profile = agent
	}
	paths := make(map[string]historyCandidate)
	add := func(id, path, prompt string) {
		if id == current.SessionID || !attention.SessionIDPattern.MatchString(id) || sessionWasClosed(id) || path == "" {
			return
		}
		info, err := os.Stat(path)
		if err == nil && info.Mode().IsRegular() && info.Size() > 0 {
			paths[id] = historyCandidate{id: id, path: path, info: info, prompt: prompt}
		}
	}
	switch agent {
	case "claude":
		root := filepath.Join(home, ".claude")
		switch profile {
		case "claude_kimi":
			root = filepath.Join(home, ".config", "claude-profiles", "kimi-home")
		case "claude_sub2api":
			root = filepath.Join(home, ".config", "claude-profiles", "home")
		}
		dir := filepath.Join(root, "projects", nonAlnum.ReplaceAllString(cwd, "-"))
		for _, path := range globHistory(filepath.Join(dir, "*.jsonl")) {
			add(strings.TrimSuffix(filepath.Base(path), ".jsonl"), path, "")
		}
	case "codex":
		// Subagent rollouts share the parent's cwd but are not user conversations.
		root := filepath.Join(home, ".codex", "sessions")
		_ = filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasPrefix(entry.Name(), "rollout-") || !strings.HasSuffix(entry.Name(), ".jsonl") {
				return nil
			}
			id := codexIDFromRollout(path)
			recordedCwd, subagent := codexRolloutMeta(path)
			if recordedCwd == cwd && !subagent {
				add(id, path, "")
			}
			return nil
		})
	case "grok":
		pattern := filepath.Join(home, ".grok", "sessions", url.PathEscape(cwd), "*", "chat_history.jsonl")
		for _, path := range globHistory(pattern) {
			add(filepath.Base(filepath.Dir(path)), path, "")
		}
	case "agy":
		for _, row := range recent {
			if row.TmuxSocket == current.TmuxSocket && row.TmuxSession == current.TmuxSession &&
				row.TmuxPane == current.TmuxPane &&
				(current.WindowName == "" || row.WindowName == current.WindowName) &&
				(current.GitBranch == "" || row.GitBranch == current.GitBranch) {
				path, foundAgent := findTranscript(row.SessionID)
				if foundAgent == "agy" {
					add(row.SessionID, path, row.LastUserPrompt)
				}
			}
		}
	}
	candidates := make([]historyCandidate, 0, len(paths))
	for _, candidate := range paths {
		candidates = append(candidates, candidate)
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].info.ModTime().After(candidates[j].info.ModTime()) })
	if len(candidates) > 100 {
		candidates = candidates[:100]
	}
	profileErr := validateNewSessionAgent(profile, false)
	items := make([]historyItem, 0, len(candidates))
	for _, candidate := range candidates {
		open := historyTargetOpen(candidate.id, cwd, profile, live)
		item := historyItem{ID: candidate.id, Title: resolveSessionTitle(candidate.id, candidate.path, agent),
			Prompt: candidate.prompt, At: lastTurnAt(candidate.path, agent), Open: open,
			CanSwitch: open || profileErr == nil}
		if item.At == 0 {
			item.At = candidate.info.ModTime().UnixMilli()
		}
		if agent == "claude" && item.Prompt == "" {
			item.Prompt = firstClaudePrompt(candidate.path)
		}
		item.Tasks, item.TaskSource = historyTasks(candidate.id, candidate.path, agent)
		if len(item.Tasks) > 0 && item.TaskSource == "prompts" {
			item.Prompt = item.Tasks[len(item.Tasks)-1].Text
		}
		if !item.CanSwitch {
			item.Unavailable = "agent profile unavailable"
		}
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].At > items[j].At })
	if len(items) > historyMax {
		items = items[:historyMax]
	}
	return items
}

func globHistory(pattern string) []string {
	paths, _ := filepath.Glob(pattern)
	return paths
}

func historyTargetOpen(id, cwd, profile string, live map[string]attention.Entry) bool {
	e, ok := live[id]
	if !ok {
		return false
	}
	_, path, cmd, _, runningProfile, alive := paneState(e)
	if alive && profileFamily(profile) == "codex" {
		screen, _ := tmux.Command(e.TmuxSocket, "capture-pane", "-p", "-t", e.TmuxPane).Output()
		if isCodexConversationLocked(string(screen)) {
			return false
		}
	}
	if runningProfile == "" && profile == sessionAgentFamily(e) {
		runningProfile = profile
	}
	if alive && runningProfile != profile && agentCommands[cmd] && profileFamily(cmd) == profileFamily(profile) {
		paneProfile, err := tmux.Command(e.TmuxSocket, "display-message", "-p", "-t", e.TmuxPane, "#{@wezterm_agent_profile}").Output()
		if err == nil && normalizeAgentProfile(strings.TrimSpace(string(paneProfile))) == profile {
			runningProfile = profile
		}
	}
	return alive && path == cwd && runningProfile == profile && isAgentPane(cmd, e)
}

func codexIDFromRollout(path string) string {
	name := strings.TrimSuffix(filepath.Base(path), ".jsonl")
	if len(name) < 36 {
		return ""
	}
	return name[len(name)-36:]
}

func codexRolloutMeta(path string) (cwd string, subagent bool) {
	f, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer f.Close()
	line, err := bufio.NewReader(io.LimitReader(f, 64<<10)).ReadBytes('\n')
	if err != nil && err != io.EOF {
		return "", false
	}
	var meta struct {
		Type    string `json:"type"`
		Payload struct {
			Cwd    string          `json:"cwd"`
			Source json.RawMessage `json:"source"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &meta) != nil || meta.Type != "session_meta" {
		return "", false
	}
	source := bytes.TrimSpace(meta.Payload.Source)
	if len(source) > 0 && source[0] == '{' {
		var kind struct {
			Subagent json.RawMessage `json:"subagent"`
		}
		if json.Unmarshal(source, &kind) == nil && len(kind.Subagent) > 0 {
			return meta.Payload.Cwd, true
		}
	}
	return meta.Payload.Cwd, false
}
