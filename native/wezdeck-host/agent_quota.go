package main

// Remaining quota per agent profile for 我的 › 智能体 (agent.profiles with
// {"quota": true}; docs/remote-sessions.md "Agent quota"). Each source is the
// cheapest one that already exists:
//
//   - claude (subscription login): the statusLine snapshots remote_limits.go
//     reads for the composer (5 h / 7 d). Gateway sessions (sub2api, Kimi)
//     never carry rate_limits there, so these are the OAuth account's.
//   - agy: its statusLine quota buckets (remote_limits.go).
//   - claude_sub2api: the gateway's own GET <base>/v1/usage with the same key
//     (Wei-Shaw/sub2api GatewayHandler.Usage, the CC Switch endpoint). A key
//     with quota / rate limits answers windows and remaining USD; a
//     subscription group key often answers only today's spend, so the next
//     source is the fallback.
//   - every Claude-family profile: the newest transcript under its config
//     root — when the latest turn ended on an API error ("You've hit your
//     5-hour limit", "403 No active subscription"), that is the quota state
//     the user would hit next.
//
// Codex, Grok and Kimi report nothing here yet: Codex rollouts carry plan
// limits only for ChatGPT login, Kimi's coding endpoint has no usage API we
// know of. Never returns keys; the gateway answer is cached 60 s on disk so
// a per-call host process does not call the gateway on every read.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type agentQuotaWindow struct {
	// 5h · 1d · 7d · 30d · total
	Window      string  `json:"window"`
	UsedPercent float64 `json:"used_percent"`
	ResetsAt    int64   `json:"resets_at,omitempty"` // unix seconds
}

type agentQuota struct {
	// statusline | gateway | transcript (the newest source that answered)
	Source        string             `json:"source"`
	At            int64              `json:"at,omitempty"` // unix seconds
	Windows       []agentQuotaWindow `json:"windows,omitempty"`
	RemainingUSD  *float64           `json:"remaining_usd,omitempty"`
	TodayUSD      *float64           `json:"today_usd,omitempty"`
	TodayRequests *int64             `json:"today_requests,omitempty"`
	Plan          string             `json:"plan,omitempty"`
	// the gateway query itself failed (not the agent's calls)
	Error string `json:"error,omitempty"`
	// the newest turn of this profile ended on an API error
	LastError      string `json:"last_error,omitempty"`
	LastErrorAt    int64  `json:"last_error_at,omitempty"` // unix seconds
	LastErrorQuota bool   `json:"last_error_quota,omitempty"`
}

const (
	agentQuotaGatewayTTL  = 60 * time.Second
	agentQuotaErrorMaxAge = 7 * 24 * time.Hour
)

var agentQuotaClient = &http.Client{Timeout: 5 * time.Second}

// quota-shaped API errors: limits, plans, balance. Other API errors (a
// network drop, 500) still show as the last error, without the quota mark.
var quotaErrorPattern = regexp.MustCompile(`(?i)\blimit\b|quota|subscription|insufficient|balance|credit|exhaust|\b402\b|\b429\b|余额|额度|限额`)

func fillAgentQuotas(profiles []agentProfile) {
	for i := range profiles {
		model := profiles[i].ModelOverride
		if model == "" {
			model = profiles[i].DefaultModel
		}
		profiles[i].Quota = agentQuotaFor(profiles[i].ID, model)
		if profiles[i].ID == "claude" {
			profiles[i].Login = readClaudeLogin(time.Now())
		}
	}
}

func agentQuotaFor(id, model string) *agentQuota {
	var quota *agentQuota
	switch id {
	case "claude":
		quota = quotaFromLimits(claudeAccountLimits())
	case "agy":
		quota = quotaFromLimits(agyAccountLimits(model))
	case "claude_sub2api":
		quota = sub2apiQuota()
	}
	if root := claudeProfileRoot(id); root != "" {
		if text, at := newestClaudeTurnError(root); text != "" {
			// a newer limits snapshot already says where the account stands
			if quota == nil || quota.Source != "statusline" || quota.At < at {
				if quota == nil {
					quota = &agentQuota{Source: "transcript"}
				}
				quota.LastError = quotaErrorLine(text, 160)
				quota.LastErrorAt = at
				quota.LastErrorQuota = quotaErrorPattern.MatchString(text)
			}
		}
	}
	return quota
}

func quotaFromLimits(limits *accountLimits) *agentQuota {
	if limits == nil {
		return nil
	}
	quota := &agentQuota{Source: "statusline", At: limits.At}
	add := func(window string, rate *rateWindow) {
		if rate != nil {
			quota.Windows = append(quota.Windows, agentQuotaWindow{Window: window, UsedPercent: rate.UsedPercentage, ResetsAt: int64(rate.ResetsAt)})
		}
	}
	add("5h", limits.FiveHour)
	add("7d", limits.SevenDay)
	return quota
}

// claudeProfileRoot is the CLAUDE_CONFIG_DIR a Claude-family profile runs
// with (agent-claude-sub2api-lib.sh, session_history_agents.go).
func claudeProfileRoot(id string) string {
	home, _ := os.UserHomeDir()
	switch id {
	case "claude":
		return filepath.Join(home, ".claude")
	case "claude_sub2api":
		return filepath.Join(home, ".config", "claude-profiles", "home")
	case "claude_kimi":
		return filepath.Join(home, ".config", "claude-profiles", "kimi-home")
	}
	return ""
}

// newestClaudeTurnError: the API error text and time (unix s) when the newest
// transcript under root ended its latest turn on one, else "".
func newestClaudeTurnError(root string) (string, int64) {
	dirs, err := os.ReadDir(filepath.Join(root, "projects"))
	if err != nil {
		return "", 0
	}
	newest, newestMod := "", time.Time{}
	for _, dir := range dirs {
		if !dir.IsDir() {
			continue
		}
		files, err := os.ReadDir(filepath.Join(root, "projects", dir.Name()))
		if err != nil {
			continue
		}
		for _, file := range files {
			if file.IsDir() || !strings.HasSuffix(file.Name(), ".jsonl") {
				continue
			}
			info, err := file.Info()
			if err == nil && info.ModTime().After(newestMod) {
				newest, newestMod = filepath.Join(root, "projects", dir.Name(), file.Name()), info.ModTime()
			}
		}
	}
	if newest == "" || time.Since(newestMod) > agentQuotaErrorMaxAge {
		return "", 0
	}
	state := latestClaudeTurnEnd(newest)
	if !state.apiError {
		return "", 0
	}
	return state.errorText, state.at / 1000
}

func quotaErrorLine(text string, max int) string {
	text = strings.TrimSpace(text)
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		text = text[:i]
	}
	if runes := []rune(text); len(runes) > max {
		text = string(runes[:max-1]) + "…"
	}
	return text
}

func agentQuotaCachePath() string {
	if dir := os.Getenv("WEZDECK_AGENT_QUOTA_DIR"); dir != "" {
		return filepath.Join(dir, "sub2api.json")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezdeck", "agent-quota", "sub2api.json")
}

func sub2apiQuota() *agentQuota {
	path := sub2apiEnvPath()
	base := strings.TrimRight(readEnvAssignment(path, "ANTHROPIC_BASE_URL"), "/")
	key := readEnvAssignment(path, "ANTHROPIC_AUTH_TOKEN")
	if key == "" {
		key = readEnvAssignment(path, "ANTHROPIC_API_KEY")
	}
	if base == "" || key == "" || strings.HasPrefix(key, "sk-your-") {
		return nil
	}
	cache := agentQuotaCachePath()
	if raw, err := os.ReadFile(cache); err == nil {
		var cached struct {
			Base  string     `json:"base"`
			Key   string     `json:"key"` // masked: a changed key refetches
			Quota agentQuota `json:"quota"`
		}
		if json.Unmarshal(raw, &cached) == nil && cached.Base == base && cached.Key == maskKey(key) &&
			time.Since(time.Unix(cached.Quota.At, 0)) < agentQuotaGatewayTTL {
			return &cached.Quota
		}
	}
	quota := fetchSub2apiQuota(base, key)
	if body, err := json.Marshal(map[string]any{"base": base, "key": maskKey(key), "quota": quota}); err == nil {
		_ = os.MkdirAll(filepath.Dir(cache), 0o700)
		_ = writePrivateFile(cache, body)
	}
	return quota
}

func fetchSub2apiQuota(base, key string) *agentQuota {
	quota := &agentQuota{Source: "gateway", At: time.Now().Unix()}
	request, err := http.NewRequest(http.MethodGet, base+"/v1/usage", nil)
	if err != nil {
		quota.Error = err.Error()
		return quota
	}
	request.Header.Set("Authorization", "Bearer "+key)
	response, err := agentQuotaClient.Do(request)
	if err != nil {
		// the URL carries no secret, but keep the message short and generic
		var urlErr interface{ Timeout() bool }
		if errors.As(err, &urlErr) && urlErr.Timeout() {
			quota.Error = "timeout"
		} else {
			quota.Error = "unreachable"
		}
		return quota
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if response.StatusCode != http.StatusOK {
		quota.Error = fmt.Sprintf("HTTP %d", response.StatusCode)
		return quota
	}
	if err := parseSub2apiUsage(body, quota); err != nil {
		quota.Error = "unreadable"
	}
	return quota
}

// parseSub2apiUsage reads both /v1/usage modes (quota_limited, unrestricted).
func parseSub2apiUsage(body []byte, quota *agentQuota) error {
	var usage struct {
		IsValid   *bool    `json:"isValid"`
		Status    string   `json:"status"`
		PlanName  string   `json:"planName"`
		Remaining *float64 `json:"remaining"`
		Quota     *struct {
			Limit float64 `json:"limit"`
			Used  float64 `json:"used"`
		} `json:"quota"`
		RateLimits []struct {
			Window  string  `json:"window"`
			Limit   float64 `json:"limit"`
			Used    float64 `json:"used"`
			ResetAt string  `json:"reset_at"`
		} `json:"rate_limits"`
		Subscription *struct {
			DailyUsage   float64  `json:"daily_usage_usd"`
			WeeklyUsage  float64  `json:"weekly_usage_usd"`
			MonthlyUsage float64  `json:"monthly_usage_usd"`
			DailyLimit   *float64 `json:"daily_limit_usd"`
			WeeklyLimit  *float64 `json:"weekly_limit_usd"`
			MonthlyLimit *float64 `json:"monthly_limit_usd"`
		} `json:"subscription"`
		Usage *struct {
			Today struct {
				Requests   *int64   `json:"requests"`
				Cost       *float64 `json:"cost"`
				ActualCost *float64 `json:"actual_cost"`
			} `json:"today"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &usage); err != nil {
		return err
	}
	quota.Plan = usage.PlanName
	if usage.IsValid != nil && !*usage.IsValid {
		quota.Error = "invalid key"
		if usage.Status != "" {
			quota.Error += " (" + usage.Status + ")"
		}
	}
	percent := func(used, limit float64) float64 {
		return math.Round(math.Min(100, math.Max(0, used/limit*100))*10) / 10
	}
	for _, rate := range usage.RateLimits {
		if rate.Limit <= 0 {
			continue
		}
		window := agentQuotaWindow{Window: rate.Window, UsedPercent: percent(rate.Used, rate.Limit)}
		if at, err := time.Parse(time.RFC3339, rate.ResetAt); err == nil {
			window.ResetsAt = at.Unix()
		}
		quota.Windows = append(quota.Windows, window)
	}
	if sub := usage.Subscription; sub != nil {
		for _, w := range []struct {
			name  string
			used  float64
			limit *float64
		}{{"1d", sub.DailyUsage, sub.DailyLimit}, {"7d", sub.WeeklyUsage, sub.WeeklyLimit}, {"30d", sub.MonthlyUsage, sub.MonthlyLimit}} {
			if w.limit != nil && *w.limit > 0 {
				quota.Windows = append(quota.Windows, agentQuotaWindow{Window: w.name, UsedPercent: percent(w.used, *w.limit)})
			}
		}
	}
	if usage.Quota != nil && usage.Quota.Limit > 0 {
		quota.Windows = append(quota.Windows, agentQuotaWindow{Window: "total", UsedPercent: percent(usage.Quota.Used, usage.Quota.Limit)})
	}
	quota.RemainingUSD = usage.Remaining
	if usage.Usage != nil {
		quota.TodayRequests = usage.Usage.Today.Requests
		quota.TodayUSD = usage.Usage.Today.ActualCost
		if quota.TodayUSD == nil {
			quota.TodayUSD = usage.Usage.Today.Cost
		}
	}
	return nil
}
