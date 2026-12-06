package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

type agentProfileSettings struct {
	Note     string `json:"note,omitempty"`
	Disabled bool   `json:"disabled,omitempty"`
	// Permission mode for new launches of this agent ("full-access"; "" or
	// "auto" = auto). agent-launcher.sh reads it; resuming a conversation keeps
	// the mode it started with (sessions.json chat "permission").
	Permission string `json:"permission,omitempty"`
	// Per-repository permission overrides keyed by canonical main checkout path
	// (same keys as repo-agents.json). Values are "auto" or "full-access".
	RepoPermissions map[string]string `json:"repo_permissions,omitempty"`
}

func validAgentPermission(value string) bool {
	return value == "" || value == "auto" || value == "full-access"
}

func validRepoPermissions(entries map[string]string) bool {
	for repo, perm := range entries {
		if strings.TrimSpace(repo) == "" || (perm != "auto" && perm != "full-access") {
			return false
		}
	}
	return true
}

func agentProfileSettingsPath(id string) string {
	if dir := os.Getenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR"); dir != "" {
		return filepath.Join(dir, id+".json")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "wezdeck", "agent-profiles", id+".json")
}

func readAgentProfileSettings(id string) (agentProfileSettings, error) {
	var empty agentProfileSettings
	body, err := os.ReadFile(agentProfileSettingsPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return empty, nil
	}
	if err != nil {
		return empty, err
	}
	var settings *agentProfileSettings
	if err := json.Unmarshal(body, &settings); err != nil {
		return empty, err
	}
	if settings == nil || !validAgentProfileNote(settings.Note) || !validAgentPermission(settings.Permission) || !validRepoPermissions(settings.RepoPermissions) {
		return empty, errors.New("invalid agent profile settings")
	}
	return *settings, nil
}

func agentProfileDisabled(id string) (bool, error) {
	settings, err := readAgentProfileSettings(id)
	return settings.Disabled, err
}

func validAgentProfileNote(note string) bool {
	if !utf8.ValidString(note) || utf8.RuneCountInString(note) > 240 {
		return false
	}
	for _, r := range note {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func cloneRepoPermissions(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func knownRepoRoots() map[string]bool {
	known := make(map[string]bool)
	for _, repo := range knownRepos() {
		known[repo.Root] = true
	}
	return known
}

func configureAgentProfileSettings(args json.RawMessage) (any, error) {
	var input struct {
		Profile         string             `json:"profile"`
		Note            *string            `json:"note"`
		Disabled        *bool              `json:"disabled"`
		Permission      *string            `json:"permission"`
		RepoPermissions *map[string]string `json:"repo_permissions"`
		RepoPermission  *struct {
			Repo       string `json:"repo"`
			Permission string `json:"permission"`
		} `json:"repo_permission"`
	}
	if json.Unmarshal(args, &input) != nil || input.Note == nil || input.Disabled == nil {
		return nil, errors.New("agent.profile.settings: bad arguments")
	}
	if !registeredAgentProfile(input.Profile) {
		return nil, errors.New("agent.profile.settings: unknown profile")
	}
	if input.RepoPermissions != nil && input.RepoPermission != nil {
		return nil, errors.New("agent.profile.settings: choose repo_permissions or repo_permission")
	}
	note := strings.TrimSpace(*input.Note)
	if !validAgentProfileNote(note) {
		return nil, errors.New("agent.profile.settings: note must be one line of at most 240 characters")
	}
	path := agentProfileSettingsPath(input.Profile)
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return nil, errors.New("agent.profile.settings: cannot lock settings")
	}
	defer unlock()
	// older clients omit permission / repo_permissions: keep the stored ones
	current, err := readAgentProfileSettings(input.Profile)
	if err != nil {
		current = agentProfileSettings{}
	}
	permission := current.Permission
	if input.Permission != nil {
		permission = strings.TrimSpace(*input.Permission)
	}
	if !validAgentPermission(permission) {
		return nil, errors.New("agent.profile.settings: permission must be auto, full-access or empty")
	}
	repoPerms := cloneRepoPermissions(current.RepoPermissions)
	if input.RepoPermissions != nil {
		known := knownRepoRoots()
		next := make(map[string]string, len(*input.RepoPermissions))
		for rawRepo, rawPerm := range *input.RepoPermissions {
			repo := strings.TrimSpace(rawRepo)
			perm := strings.TrimSpace(rawPerm)
			if perm == "" {
				continue
			}
			if !validAgentPermission(perm) {
				return nil, errors.New("agent.profile.settings: repo permission must be auto, full-access or empty")
			}
			if !known[repo] && current.RepoPermissions[repo] == "" {
				return nil, errors.New("agent.profile.settings: unknown repository")
			}
			next[repo] = perm
		}
		if len(next) == 0 {
			repoPerms = nil
		} else {
			repoPerms = next
		}
	} else if input.RepoPermission != nil {
		repo := strings.TrimSpace(input.RepoPermission.Repo)
		perm := strings.TrimSpace(input.RepoPermission.Permission)
		if repo == "" {
			return nil, errors.New("agent.profile.settings: missing repository")
		}
		if !validAgentPermission(perm) {
			return nil, errors.New("agent.profile.settings: repo permission must be auto, full-access or empty")
		}
		if perm == "" {
			delete(repoPerms, repo)
			if len(repoPerms) == 0 {
				repoPerms = nil
			}
		} else {
			known := knownRepoRoots()
			if !known[repo] {
				return nil, errors.New("agent.profile.settings: unknown repository")
			}
			if repoPerms == nil {
				repoPerms = map[string]string{}
			}
			repoPerms[repo] = perm
		}
	}
	if note == "" && !*input.Disabled && permission == "" && len(repoPerms) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("agent.profile.settings: cannot clear settings")
		}
	} else {
		body, err := json.Marshal(agentProfileSettings{
			Note:            note,
			Disabled:        *input.Disabled,
			Permission:      permission,
			RepoPermissions: repoPerms,
		})
		if err != nil || writePrivateFile(path, append(body, '\n')) != nil {
			return nil, errors.New("agent.profile.settings: cannot save settings")
		}
	}
	hostlog.Logf("agent_profile", "profile=%s disabled=%t note_present=%t permission=%q repo_permissions=%d",
		input.Profile, *input.Disabled, note != "", permission, len(repoPerms))
	return map[string]any{"v": 1, "ok": true}, nil
}

// setAgentRepoPermission persists a per-repository permission override for one
// agent profile (called when the user switches permission mode from a session's
// status bar). If permission matches the agent's effective default, the repo
// override is cleared so the file stays minimal.
func setAgentRepoPermission(profileID, repoRoot, permission string) error {
	profileID = strings.ReplaceAll(strings.TrimSpace(profileID), "-", "_")
	repoRoot = strings.TrimSpace(repoRoot)
	if !registeredAgentProfile(profileID) || repoRoot == "" || (permission != "auto" && permission != "full-access") {
		return nil
	}
	path := agentProfileSettingsPath(profileID)
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return err
	}
	defer unlock()
	current, err := readAgentProfileSettings(profileID)
	if err != nil {
		current = agentProfileSettings{}
	}
	defaultPerm := current.Permission
	if defaultPerm == "" {
		defaultPerm = "auto"
	}
	repoPerms := cloneRepoPermissions(current.RepoPermissions)
	if permission == defaultPerm {
		delete(repoPerms, repoRoot)
		if len(repoPerms) == 0 {
			repoPerms = nil
		}
	} else {
		if repoPerms == nil {
			repoPerms = map[string]string{}
		}
		repoPerms[repoRoot] = permission
	}
	if current.Note == "" && !current.Disabled && current.Permission == "" && len(repoPerms) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	} else {
		body, err := json.Marshal(agentProfileSettings{
			Note:            current.Note,
			Disabled:        current.Disabled,
			Permission:      current.Permission,
			RepoPermissions: repoPerms,
		})
		if err != nil {
			return err
		}
		if err := writePrivateFile(path, append(body, '\n')); err != nil {
			return err
		}
	}
	hostlog.Logf("agent_profile", "profile=%s repo_permission=%q repo=%q source=session_switch repo_permissions=%d",
		profileID, permission, repoRoot, len(repoPerms))
	return nil
}
