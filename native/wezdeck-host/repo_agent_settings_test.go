package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRepositoryAgentSettingResolvesAndPersists(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	t.Setenv("MANAGED_AGENT_PROFILE", "claude")
	repo, _ := newSessionFixture(t)
	settingsPath := os.Getenv("WEZDECK_REPO_AGENT_SETTINGS_FILE")
	profile, source, err := repoAgentProfile(repo)
	if err != nil || profile != "claude" || source != "system" {
		t.Fatalf("system default: %q %q %v", profile, source, err)
	}
	args, _ := json.Marshal(map[string]string{"repo": repo, "profile": "codex"})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	profile, source, err = repoAgentProfile(repo)
	if err != nil || profile != "codex" || source != "repo" {
		t.Fatalf("repository default: %q %q %v", profile, source, err)
	}
	listed, err := listRepos()
	if err != nil {
		t.Fatal(err)
	}
	choices := listed.(map[string]any)["repos"].([]repoChoice)
	if len(choices) != 1 || choices[0].AgentProfile != "codex" || choices[0].AgentSource != "repo" || choices[0].SystemAgentProfile != "claude" {
		t.Fatalf("repo list: %+v", choices)
	}
	if info, err := os.Stat(settingsPath); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("settings permissions: %v %v", info, err)
	}
	args, _ = json.Marshal(map[string]string{"repo": repo, "profile": ""})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	profile, source, err = repoAgentProfile(repo)
	if err != nil || profile != "claude" || source != "system" {
		t.Fatalf("restored system default: %q %q %v", profile, source, err)
	}
}

func TestRepositoryAgentSettingRejectsUnknownRepoAndProfile(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	t.Setenv("CLAUDE_KIMI_ENV", filepath.Join(t.TempDir(), "missing-kimi.env"))
	repo, _ := newSessionFixture(t)
	for _, input := range []map[string]string{
		{"repo": filepath.Dir(repo), "profile": "codex"},
		{"repo": repo, "profile": "shell;rm"},
		{"repo": repo, "profile": "claude_kimi"},
	} {
		args, _ := json.Marshal(input)
		if _, err := setRepoAgentProfile(args); err == nil {
			t.Fatalf("accepted %+v", input)
		}
	}
}

func TestRepositoryAgentIgnoresWorkspaceMap(t *testing.T) {
	t.Setenv("MANAGED_AGENT_PROFILE", "claude")
	repo, _ := newSessionFixture(t)
	host := t.TempDir()
	mapPath := filepath.Join(host, "wezterm-x", "local", "workspace-agent-map.tsv")
	if err := os.MkdirAll(filepath.Dir(mapPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mapPath, []byte(repo+"\tgrok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_REPO", host)
	profile, sourceKind, err := repoAgentProfile(repo)
	if err != nil || profile != "claude" || sourceKind != "system" {
		t.Fatalf("workspace map must not select agent: %q %q %v", profile, sourceKind, err)
	}
}

func TestRepositoryAgentBatchIsAtomic(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	repo, _ := newSessionFixture(t)
	other := filepath.Join(t.TempDir(), "other")
	if out, err := exec.Command("git", "init", "-q", other).CombinedOutput(); err != nil {
		t.Fatalf("git init: %s", out)
	}
	ledger := os.Getenv("WEZDECK_ACCESS_LEDGER")
	body, _ := json.Marshal(map[string]any{"worktrees": map[string]any{repo: map[string]int{"last_access_ms": 5}, other: map[string]int{"last_access_ms": 4}}})
	if err := os.WriteFile(ledger, body, 0o600); err != nil {
		t.Fatal(err)
	}
	args, _ := json.Marshal(map[string]any{"repos": []string{repo, other}, "profile": "grok"})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	settings, err := readRepoAgentSettings()
	if err != nil || settings[repo] != "grok" || settings[other] != "grok" {
		t.Fatalf("batch settings: %+v %v", settings, err)
	}
	args, _ = json.Marshal(map[string]any{"repos": []string{repo, filepath.Dir(other)}, "profile": "codex"})
	if _, err := setRepoAgentProfile(args); err == nil {
		t.Fatal("accepted partially unknown batch")
	}
	settings, _ = readRepoAgentSettings()
	if settings[repo] != "grok" || settings[other] != "grok" {
		t.Fatalf("partial batch write: %+v", settings)
	}
	args, _ = json.Marshal(map[string]any{"repos": []string{repo, other}, "profile": ""})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	settings, _ = readRepoAgentSettings()
	if len(settings) != 0 {
		t.Fatalf("batch clear: %+v", settings)
	}
}

func TestSystemAgentSettingAppliesToUnconfiguredRepositories(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	t.Setenv("MANAGED_AGENT_PROFILE", "claude")
	repo, _ := newSessionFixture(t)
	args, _ := json.Marshal(map[string]string{"scope": "system", "profile": "codex"})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	profile, source, err := repoAgentProfile(repo)
	if err != nil || profile != "codex" || source != "system" {
		t.Fatalf("system setting: %q %q %v", profile, source, err)
	}
	args, _ = json.Marshal(map[string]string{"repo": repo, "profile": "grok"})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	profile, source, err = repoAgentProfile(repo)
	if err != nil || profile != "grok" || source != "repo" {
		t.Fatalf("repository setting: %q %q %v", profile, source, err)
	}
	args, _ = json.Marshal(map[string]string{"scope": "system", "profile": ""})
	if _, err := setRepoAgentProfile(args); err != nil {
		t.Fatal(err)
	}
	if activeAgentProfile() != "claude" {
		t.Fatalf("machine fallback: %q", activeAgentProfile())
	}
}

func TestRepositoryListSurvivesCorruptSettings(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	repo, _ := newSessionFixture(t)
	if err := os.WriteFile(repoAgentSettingsPath(), []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	result, err := listRepos()
	if err != nil {
		t.Fatal(err)
	}
	listed := result.(map[string]any)
	choices := listed["repos"].([]repoChoice)
	if listed["settings_error"] != true || len(choices) != 1 || choices[0].Root != repo || choices[0].AgentProfile == "" || choices[0].AgentSource != "system" {
		t.Fatalf("degraded repository list: %+v", listed)
	}
	_, err = startNewSession(json.RawMessage(`{"repo":"` + repo + `","name":"test","prompt":"hi"}`))
	if err == nil || !strings.Contains(err.Error(), "invalid repository agent settings") {
		t.Fatalf("default creation should refuse corrupt settings: %v", err)
	}
}

func TestNewSessionRejectsUnknownResolvedAgent(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	repo, _ := newSessionFixture(t)
	body, _ := json.Marshal(repoAgentSettings{repo: "not_a_real_agent"})
	if err := os.WriteFile(repoAgentSettingsPath(), body, 0o600); err != nil {
		t.Fatal(err)
	}
	args, _ := json.Marshal(map[string]string{"repo": repo, "name": "test", "prompt": "hi"})
	_, err := startNewSession(args)
	if err == nil || err.Error() != "session.new: unknown agent profile" {
		t.Fatalf("unknown resolved profile: %v", err)
	}
}

func TestNewSessionDistinguishesUnreadableAgentSettings(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	t.Setenv("MANAGED_AGENT_PROFILE", "claude")
	settingsDir := t.TempDir()
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", settingsDir)
	repo, _ := newSessionFixture(t)
	if err := os.WriteFile(filepath.Join(settingsDir, "claude.json"), []byte("bad json"), 0o600); err != nil {
		t.Fatal(err)
	}
	args, _ := json.Marshal(map[string]string{"repo": repo, "name": "test", "prompt": "hi"})
	_, err := startNewSession(args)
	if err == nil || !strings.Contains(err.Error(), "cannot read claude agent settings") {
		t.Fatalf("unreadable profile settings: %v", err)
	}
}

func TestRepositoryAgentSettingsLockBlocksConcurrentWriter(t *testing.T) {
	_, _ = newSessionFixture(t)
	unlock, err := lockPrivateStateFile(repoAgentSettingsPath())
	if err != nil {
		t.Fatal(err)
	}
	acquired := make(chan error, 1)
	go func() {
		release, err := lockPrivateStateFile(repoAgentSettingsPath())
		if err == nil {
			release()
		}
		acquired <- err
	}()
	select {
	case err := <-acquired:
		unlock()
		t.Fatalf("second writer acquired lock early: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	unlock()
	select {
	case err := <-acquired:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("second writer did not acquire released lock")
	}
}
