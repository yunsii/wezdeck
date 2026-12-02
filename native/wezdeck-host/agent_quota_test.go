package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseSub2apiUsageQuotaLimited(t *testing.T) {
	body := `{"mode":"quota_limited","isValid":true,"status":"active","quota":{"limit":50,"used":20,"remaining":30,"unit":"USD"},"remaining":30,
"rate_limits":[{"window":"5h","limit":10,"used":2.5,"remaining":7.5,"reset_at":"2026-12-02T10:00:00Z"},{"window":"7d","limit":0,"used":1}],
"usage":{"today":{"requests":12,"cost":1.5,"actual_cost":0.75}}}`
	quota := &agentQuota{}
	if err := parseSub2apiUsage([]byte(body), quota); err != nil {
		t.Fatal(err)
	}
	if len(quota.Windows) != 2 || quota.Windows[0].Window != "5h" || quota.Windows[0].UsedPercent != 25 || quota.Windows[0].ResetsAt == 0 {
		t.Fatalf("rate windows: %+v", quota.Windows)
	}
	if quota.Windows[1].Window != "total" || quota.Windows[1].UsedPercent != 40 {
		t.Fatalf("total quota: %+v", quota.Windows[1])
	}
	if quota.RemainingUSD == nil || *quota.RemainingUSD != 30 || quota.TodayUSD == nil || *quota.TodayUSD != 0.75 || *quota.TodayRequests != 12 {
		t.Fatalf("money: %+v", quota)
	}
}

func TestParseSub2apiUsageSubscriptionWithoutLimits(t *testing.T) {
	// what a subscription-group key answers when the subscription is not in
	// the request context: a plan name and today's spend, no remaining
	body := `{"mode":"unrestricted","isValid":true,"planName":"team","unit":"USD","usage":{"today":{"requests":3,"actual_cost":0.2}}}`
	quota := &agentQuota{}
	if err := parseSub2apiUsage([]byte(body), quota); err != nil {
		t.Fatal(err)
	}
	if quota.Plan != "team" || len(quota.Windows) != 0 || quota.RemainingUSD != nil || *quota.TodayRequests != 3 {
		t.Fatalf("subscription: %+v", quota)
	}
	body = `{"mode":"unrestricted","isValid":true,"planName":"team","remaining":4,"subscription":{"daily_usage_usd":3,"weekly_usage_usd":9,"monthly_usage_usd":9,"daily_limit_usd":4,"weekly_limit_usd":null,"monthly_limit_usd":100}}`
	quota = &agentQuota{}
	_ = parseSub2apiUsage([]byte(body), quota)
	if len(quota.Windows) != 2 || quota.Windows[0].Window != "1d" || quota.Windows[0].UsedPercent != 75 || quota.Windows[1].Window != "30d" {
		t.Fatalf("subscription windows: %+v", quota.Windows)
	}
	quota = &agentQuota{}
	_ = parseSub2apiUsage([]byte(`{"isValid":false,"status":"quota_exhausted"}`), quota)
	if quota.Error != "invalid key (quota_exhausted)" {
		t.Fatalf("invalid key: %q", quota.Error)
	}
}

func TestSub2apiQuotaCachesAndNeverStoresKey(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/usage" || r.Header.Get("Authorization") != "Bearer sk-test-secret-1234" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"isValid":true,"planName":"p","remaining":8}`))
	}))
	defer server.Close()
	dir := t.TempDir()
	env := filepath.Join(dir, "sub2api.env")
	_ = os.WriteFile(env, []byte("ANTHROPIC_BASE_URL="+server.URL+"/\nANTHROPIC_AUTH_TOKEN='sk-test-secret-1234'\n"), 0o600)
	t.Setenv("CLAUDE_SUB2API_ENV", env)
	t.Setenv("WEZDECK_AGENT_QUOTA_DIR", dir)

	first := sub2apiQuota()
	if first == nil || first.Error != "" || first.RemainingUSD == nil || *first.RemainingUSD != 8 {
		t.Fatalf("first: %+v", first)
	}
	if second := sub2apiQuota(); second == nil || calls.Load() != 1 {
		t.Fatalf("second read must come from the cache, calls=%d", calls.Load())
	}
	cached, _ := os.ReadFile(filepath.Join(dir, "sub2api.json"))
	if strings.Contains(string(cached), "secret") {
		t.Fatal("the cache must not hold the key")
	}
	// expired cache refetches
	var stale map[string]any
	_ = json.Unmarshal(cached, &stale)
	stale["quota"].(map[string]any)["at"] = time.Now().Add(-2 * time.Minute).Unix()
	body, _ := json.Marshal(stale)
	_ = os.WriteFile(filepath.Join(dir, "sub2api.json"), body, 0o600)
	_ = sub2apiQuota()
	if calls.Load() != 2 {
		t.Fatalf("stale cache must refetch, calls=%d", calls.Load())
	}

	_ = os.Remove(filepath.Join(dir, "sub2api.json"))
	_ = os.WriteFile(env, []byte("ANTHROPIC_BASE_URL="+server.URL+"\nANTHROPIC_AUTH_TOKEN=sk-wrong-key-9999\n"), 0o600)
	if got := sub2apiQuota(); got == nil || got.Error != "HTTP 401" {
		t.Fatalf("rejected key: %+v", got)
	}
}

func TestAgentQuotaLastErrorFromNewestTranscript(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_CLAUDE_STATUS_DIR", filepath.Join(home, "status"))
	root := filepath.Join(home, ".config", "claude-profiles", "kimi-home", "projects", "-repo")
	_ = os.MkdirAll(root, 0o700)
	now := time.Now().UTC()
	user := `{"type":"user","timestamp":"` + now.Add(-time.Minute).Format(time.RFC3339) + `","message":{"role":"user","content":"go"}}`
	failed := `{"type":"assistant","timestamp":"` + now.Format(time.RFC3339) + `","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","content":[{"type":"text","text":"API Error: 403 No active subscription found for this key\ndetails"}]}}`
	ok := `{"type":"assistant","timestamp":"` + now.Format(time.RFC3339) + `","message":{"role":"assistant","model":"k3","content":[{"type":"text","text":"done"}]}}`
	older := filepath.Join(root, "a.jsonl")
	newer := filepath.Join(root, "b.jsonl")
	_ = os.WriteFile(older, []byte(user+"\n"+ok+"\n"), 0o600)
	_ = os.WriteFile(newer, []byte(user+"\n"+failed+"\n"), 0o600)
	_ = os.Chtimes(older, now.Add(-time.Hour), now.Add(-time.Hour))

	quota := agentQuotaFor("claude_kimi", "")
	if quota == nil || quota.Source != "transcript" || !quota.LastErrorQuota ||
		quota.LastError != "API Error: 403 No active subscription found for this key" || quota.LastErrorAt != now.Unix() {
		t.Fatalf("last error: %+v", quota)
	}
	// the newest transcript succeeded: nothing to report
	_ = os.Chtimes(older, now.Add(time.Minute), now.Add(time.Minute))
	if quota := agentQuotaFor("claude_kimi", ""); quota != nil {
		t.Fatalf("a later success clears it: %+v", quota)
	}
	if agentQuotaFor("grok", "") != nil {
		t.Fatal("no source for grok")
	}
}

func TestAgentQuotaNewerLimitsHideOlderError(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	status := filepath.Join(home, "status")
	t.Setenv("WEZDECK_CLAUDE_STATUS_DIR", status)
	root := filepath.Join(home, ".claude", "projects", "-repo")
	_ = os.MkdirAll(root, 0o700)
	_ = os.MkdirAll(status, 0o700)
	at := time.Now().Add(-time.Hour).UTC()
	failed := `{"type":"assistant","timestamp":"` + at.Format(time.RFC3339) + `","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","content":[{"type":"text","text":"You've hit your 5-hour limit · resets 7pm"}]}}`
	_ = os.WriteFile(filepath.Join(root, "s.jsonl"), []byte(failed+"\n"), 0o600)
	write := func(ts int64) {
		_ = os.WriteFile(filepath.Join(status, "x.json"), []byte(`{"ts":`+strconv.FormatInt(ts, 10)+`,"rate_limits":{"five_hour":{"used_percentage":12,"resets_at":1}}}`), 0o600)
	}
	write(at.Add(-time.Minute).Unix())
	quota := agentQuotaFor("claude", "")
	if quota == nil || len(quota.Windows) != 1 || quota.LastError == "" || !quota.LastErrorQuota {
		t.Fatalf("older limits keep the error: %+v", quota)
	}
	write(time.Now().Unix())
	if quota := agentQuotaFor("claude", ""); quota == nil || quota.LastError != "" || quota.Windows[0].UsedPercent != 12 {
		t.Fatalf("newer limits hide it: %+v", quota)
	}
}
