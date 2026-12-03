package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

type repoAgentSettings map[string]string

func repoAgentSettingsPath() string {
	if path := os.Getenv("WEZDECK_REPO_AGENT_SETTINGS_FILE"); path != "" {
		return path
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "wezdeck", "repo-agents.json")
}

func systemAgentSettingsPath() string {
	if path := os.Getenv("WEZDECK_SYSTEM_AGENT_SETTINGS_FILE"); path != "" {
		return path
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "wezdeck", "system-agent")
}

func readRepoAgentSettings() (repoAgentSettings, error) {
	body, err := os.ReadFile(repoAgentSettingsPath())
	if errors.Is(err, os.ErrNotExist) {
		return repoAgentSettings{}, nil
	}
	if err != nil {
		return nil, err
	}
	var settings repoAgentSettings
	if err := json.Unmarshal(body, &settings); err != nil || settings == nil {
		return nil, errors.New("invalid repository agent settings")
	}
	return settings, nil
}

func repoAgentProfile(repo string) (profile, source string, err error) {
	settings, err := readRepoAgentSettings()
	if err != nil {
		return "", "", err
	}
	if profile := settings[repo]; profile != "" {
		return profile, "repo", nil
	}
	return activeAgentProfile(), "system", nil
}

func lockPrivateStateFile(path string) (func(), error) {
	path += ".lock"
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX); err != nil {
		file.Close()
		return nil, err
	}
	return func() {
		_ = syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
		_ = file.Close()
	}, nil
}

func setRepoAgentProfile(args json.RawMessage) (any, error) {
	var input struct {
		Scope   string   `json:"scope"`
		Repo    string   `json:"repo"`
		Repos   []string `json:"repos"`
		Profile string   `json:"profile"`
	}
	if json.Unmarshal(args, &input) != nil {
		return nil, errors.New("repo.agent.set: bad arguments")
	}
	if input.Scope != "" && input.Scope != "system" {
		return nil, errors.New("repo.agent.set: invalid scope")
	}
	if input.Scope == "system" && (input.Repo != "" || len(input.Repos) != 0) {
		return nil, errors.New("repo.agent.set: system default cannot name repositories")
	}
	if input.Repo != "" {
		if len(input.Repos) != 0 {
			return nil, errors.New("repo.agent.set: choose repo or repos")
		}
		input.Repos = []string{input.Repo}
	}
	if input.Scope != "system" && len(input.Repos) == 0 {
		return nil, errors.New("repo.agent.set: no repositories selected")
	}
	if input.Scope != "system" {
		known := make(map[string]bool)
		for _, repo := range knownRepos() {
			known[repo.Root] = true
		}
		seen := make(map[string]bool)
		for _, repo := range input.Repos {
			if !known[repo] || seen[repo] {
				return nil, errors.New("repo.agent.set: unknown or duplicate repository")
			}
			seen[repo] = true
		}
	}
	if input.Profile != "" {
		valid := false
		profiles, err := listAgentProfiles()
		if err != nil {
			return nil, err
		}
		for _, profile := range profiles.(map[string]any)["profiles"].([]agentProfile) {
			if profile.ID == input.Profile && !profile.Disabled {
				valid = true
				break
			}
		}
		if !valid {
			return nil, errors.New("repo.agent.set: unavailable agent profile")
		}
		if input.Profile == "claude_kimi" && !kimiConfigured() {
			return nil, errors.New("repo.agent.set: configure the Kimi API key first")
		}
	}
	if input.Scope == "system" {
		unlock, err := lockPrivateStateFile(systemAgentSettingsPath())
		if err != nil {
			return nil, errors.New("repo.agent.set: cannot lock system default")
		}
		defer unlock()
		if input.Profile == "" {
			if err := os.Remove(systemAgentSettingsPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
				return nil, errors.New("repo.agent.set: cannot clear system default")
			}
		} else if err := writePrivateFile(systemAgentSettingsPath(), []byte(input.Profile+"\n")); err != nil {
			return nil, errors.New("repo.agent.set: cannot save system default")
		}
		hostlog.Logf("repo_agent", "scope=system repos=0 profile=%q", input.Profile)
		return map[string]any{"v": 1, "ok": true, "updated": 1}, nil
	}
	unlock, err := lockPrivateStateFile(repoAgentSettingsPath())
	if err != nil {
		return nil, errors.New("repo.agent.set: cannot lock settings")
	}
	defer unlock()
	settings, err := readRepoAgentSettings()
	if err != nil {
		return nil, err
	}
	for _, repo := range input.Repos {
		if input.Profile == "" {
			delete(settings, repo)
		} else {
			settings[repo] = input.Profile
		}
	}
	body, _ := json.Marshal(settings)
	if err := writePrivateFile(repoAgentSettingsPath(), append(body, '\n')); err != nil {
		return nil, errors.New("repo.agent.set: cannot save settings")
	}
	hostlog.Logf("repo_agent", "scope=repository repos=%d profile=%q source=%s", len(input.Repos), input.Profile, map[bool]string{true: "system", false: "repo"}[input.Profile == ""])
	return map[string]any{"v": 1, "ok": true, "updated": len(input.Repos)}, nil
}
