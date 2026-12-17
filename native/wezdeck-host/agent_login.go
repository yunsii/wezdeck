package main

// When the Claude subscription login ends (docs/workspaces.md "Agent login
// expiry"). An OAuth login has a fixed end that token refreshes do not move;
// past it every session fails with "Login reached its time limit" until
// someone runs /login. Claude Code keeps that end in its credentials file
// (`claude auth status` prints the same instant as loginExpiresAt), so it is
// read from there: starting the CLI on every 30 s poll would be far dearer.
//
// That instant is the latest end. `claude auth status --text` gives a range
// ("between 2027-01-10 and 2027-01-13") and the docs say to sign in before
// the earlier date, so every lead time here counts from the earlier one. The
// three-day width is observed, not documented.
// Only the two timestamps' presence and value leave this file, never a token.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const (
	agentLoginEndRange = 72 * time.Hour
	// three days: a Friday warning still covers the weekend
	agentLoginWarn = 72 * time.Hour
	agentLoginCrit = 24 * time.Hour
)

type agentLogin struct {
	Agent     string `json:"agent"`
	EndsFrom  int64  `json:"ends_from"`  // unix ms: may end from here on
	ExpiresAt int64  `json:"expires_at"` // unix ms: has ended by here
	Level     string `json:"level"`      // ok | warn | crit | expired
}

// agentLoginState is what the push watcher remembers: the last end it saw
// (the CLI may drop the credentials once they expire) and the last level it
// pushed for that end.
type agentLoginState struct {
	ExpiresAt int64  `json:"expires_at"`
	Level     string `json:"level,omitempty"`
	Pushed    string `json:"pushed,omitempty"`
}

func agentLoginStatePath() string {
	return filepath.Join(filepath.Dir(resourcePushPath()), "agent-login.json")
}

func readAgentLoginState() agentLoginState {
	var state agentLoginState
	if raw, err := os.ReadFile(agentLoginStatePath()); err == nil {
		_ = json.Unmarshal(raw, &state)
	}
	return state
}

func agentLoginLevel(expiresAt int64, now time.Time) string {
	end := time.UnixMilli(expiresAt)
	left := end.Add(-agentLoginEndRange).Sub(now)
	switch {
	case !now.Before(end):
		return "expired"
	case left <= agentLoginCrit:
		return "crit"
	case left <= agentLoginWarn:
		return "warn"
	}
	return "ok"
}

// readClaudeLogin is nil when there is no login with a known end: an API-key
// setup, a CLI too old to record it, or a logout before the end.
func readClaudeLogin(now time.Time) *agentLogin {
	var file struct {
		OAuth struct {
			RefreshToken string `json:"refreshToken"`
			ExpiresAt    int64  `json:"refreshTokenExpiresAt"`
		} `json:"claudeAiOauth"`
	}
	raw, err := os.ReadFile(filepath.Join(claudeProfileRoot("claude"), ".credentials.json"))
	if err == nil {
		err = json.Unmarshal(raw, &file)
	}
	expiresAt := file.OAuth.ExpiresAt
	if err != nil || file.OAuth.RefreshToken == "" {
		expiresAt = readAgentLoginState().ExpiresAt
		if expiresAt > now.UnixMilli() {
			return nil
		}
	}
	if expiresAt <= 0 {
		return nil
	}
	return &agentLogin{
		Agent: "claude", EndsFrom: expiresAt - agentLoginEndRange.Milliseconds(),
		ExpiresAt: expiresAt, Level: agentLoginLevel(expiresAt, now),
	}
}

// observeAgentLogin pushes once per level and login; a new login starts over.
func observeAgentLogin(login *agentLogin, now time.Time, emit func(pushEmitFrame) bool) {
	if login == nil {
		return
	}
	previous := readAgentLoginState()
	state := previous
	if state.ExpiresAt != login.ExpiresAt {
		state = agentLoginState{ExpiresAt: login.ExpiresAt}
	}
	if state.Level != login.Level {
		hostlog.Logf("agent_login", "agent=%s from=%s to=%s expires_at=%d outcome=state",
			login.Agent, previous.Level, login.Level, login.ExpiresAt)
		state.Level = login.Level
	}
	if login.Level != "ok" && state.Pushed != login.Level && emit(pushEmitFrame{
		T: "push.emit", EventID: fmt.Sprintf("agent-login-%s-%s-%d", login.Agent, login.Level, login.ExpiresAt),
		Kind: "agent_login", Tag: "agent-login:" + login.Agent,
		URL: "/console/me/agents#" + login.Agent, TargetPath: "/console/me/agents",
		Title: agentLoginPushTitle(login.Level), Body: agentLoginPushBody(login, now),
	}) {
		state.Pushed = login.Level
		hostlog.Logf("agent_login", "agent=%s level=%s outcome=emit", login.Agent, login.Level)
	}
	if state == previous {
		return
	}
	body, err := json.Marshal(state)
	if err == nil {
		err = os.MkdirAll(filepath.Dir(agentLoginStatePath()), 0o700)
	}
	if err == nil {
		err = writePrivateFile(agentLoginStatePath(), body)
	}
	if err != nil {
		hostlog.Logf("agent_login", "outcome=state_failed err=%q", err)
	}
}

func agentLoginPushTitle(level string) string {
	if level == "expired" {
		return "Claude 登录已过期"
	}
	return "Claude 登录即将过期"
}

func agentLoginPushBody(login *agentLogin, now time.Time) string {
	if login.Level == "expired" {
		return "所有 Claude 会话都会报错，请在终端运行 /login"
	}
	from := time.UnixMilli(login.EndsFrom)
	left := from.Sub(now)
	if left <= 0 {
		return "随时可能失效，请现在就在终端运行 /login"
	}
	rest := fmt.Sprintf("%d 小时", int(left.Hours()))
	if left >= 48*time.Hour {
		rest = fmt.Sprintf("%d 天", int(left.Hours()/24))
	} else if left < time.Hour {
		rest = "不到 1 小时"
	}
	return fmt.Sprintf("%s后（%s 起）随时可能失效，请提前在终端运行 /login", rest, from.Local().Format("1 月 2 日 15:04"))
}
