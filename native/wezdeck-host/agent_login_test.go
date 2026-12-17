package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeClaudeLogin(t *testing.T, refresh string, expiresAt int64) {
	t.Helper()
	path := filepath.Join(os.Getenv("HOME"), ".claude", ".credentials.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"a","refreshToken":%q,"expiresAt":1,"refreshTokenExpiresAt":%d}}`, refresh, expiresAt)
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestAgentLoginPushesOncePerLevelAndLogin(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("WEZDECK_RESOURCE_PUSH_STATE_FILE", filepath.Join(t.TempDir(), "push.json"))
	end := time.Unix(1800000000, 0)
	writeClaudeLogin(t, "r", end.UnixMilli())
	connected := true
	var events []pushEmitFrame
	at := func(now time.Time, level string, pushes int) {
		t.Helper()
		login := readClaudeLogin(now)
		if login == nil || login.Level != level {
			t.Fatalf("want level %s: %+v", level, login)
		}
		observeAgentLogin(login, now, func(frame pushEmitFrame) bool {
			if connected {
				events = append(events, frame)
			}
			return connected
		})
		if len(events) != pushes {
			t.Fatalf("%s: want %d pushes, got %+v", level, pushes, events)
		}
	}
	from := end.Add(-72 * time.Hour) // it may end from here on
	at(from.Add(-73*time.Hour), "ok", 0)
	connected = false
	at(from.Add(-72*time.Hour), "warn", 0)
	connected = true // a push lost while offline is retried
	at(from.Add(-71*time.Hour), "warn", 1)
	at(from.Add(-50*time.Hour), "warn", 1)
	at(from.Add(-24*time.Hour), "crit", 2)
	at(from.Add(time.Hour), "crit", 2)
	at(end, "expired", 3)
	at(end.Add(7*time.Hour), "expired", 3)
	if events[0].Kind != "agent_login" || !strings.Contains(events[0].Body, "2 天") ||
		!strings.Contains(events[1].Body, "24 小时") || events[2].Title != "Claude 登录已过期" {
		t.Fatalf("push text: %+v", events)
	}
	// a new login clears it and is warned about on its own
	next := end.Add(28 * 24 * time.Hour)
	writeClaudeLogin(t, "r2", next.UnixMilli())
	at(end.Add(8*time.Hour), "ok", 3)
	at(next.Add(-time.Hour), "crit", 4)
	if !strings.Contains(events[3].Body, "随时可能失效，请现在") {
		t.Fatalf("inside the range: %+v", events[3])
	}
}

func TestAgentLoginWithoutCredentials(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("WEZDECK_RESOURCE_PUSH_STATE_FILE", filepath.Join(t.TempDir(), "push.json"))
	end := time.Unix(1800000000, 0)
	if login := readClaudeLogin(end); login != nil {
		t.Fatalf("never logged in: %+v", login)
	}
	writeClaudeLogin(t, "r", 0)
	if login := readClaudeLogin(end); login != nil {
		t.Fatalf("no recorded end: %+v", login)
	}
	writeClaudeLogin(t, "r", end.UnixMilli())
	before := end.Add(-time.Hour)
	observeAgentLogin(readClaudeLogin(before), before, func(pushEmitFrame) bool { return true })
	writeClaudeLogin(t, "", 0)
	if login := readClaudeLogin(before); login != nil {
		t.Fatalf("logout before the end is not an expiry: %+v", login)
	}
	if login := readClaudeLogin(end.Add(time.Minute)); login == nil || login.Level != "expired" {
		t.Fatalf("credentials dropped at the end: %+v", login)
	}
}
