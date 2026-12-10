package main

import (
	"errors"
	"testing"
	"time"
)

func TestOTelVerdictRestartsOnlyAgentsMissingTheLauncherMarker(t *testing.T) {
	env := func(kv ...string) []byte {
		var b []byte
		for _, s := range kv {
			b = append(b, s...)
			b = append(b, 0)
		}
		return b
	}
	plain := env("HOME=/h", "PATH=/bin")
	cases := []struct {
		name    string
		family  string
		up      bool
		environ []byte
		err     error
		want    bool
	}{
		{"claude without otel, collector up", "claude", true, plain, nil, true},
		{"codex without otel", "codex", true, plain, nil, true},
		{"grok without otel", "grok", true, plain, nil, true},
		{"agy has no otel route", "agy", true, plain, nil, false},
		{"collector down: a restart would not help", "claude", false, plain, nil, false},
		{"injected by the launcher", "claude", true, env("OTEL_RESOURCE_ATTRIBUTES=wezdeck.provider=claude,wezdeck.profile=claude"), nil, false},
		{"opted out", "claude", true, env("WEZDECK_OTEL_ENABLED=0"), nil, false},
		{"caller-owned endpoint", "grok", true, env("OTEL_EXPORTER_OTLP_ENDPOINT=http://elsewhere"), nil, false},
		{"foreign resource attrs only", "claude", true, env("OTEL_RESOURCE_ATTRIBUTES=service.name=x"), nil, true},
		{"environ unreadable", "claude", true, nil, errors.New("denied"), false},
	}
	for _, c := range cases {
		got := otelVerdict(c.family, c.up, c.environ, c.err)
		if (got != nil) != c.want {
			t.Errorf("%s: got %+v, want restart=%v", c.name, got, c.want)
		}
		if got != nil && got.Reason != "otel" {
			t.Errorf("%s: reason %q", c.name, got.Reason)
		}
	}
}

func TestTCPListeningParsesProcNetTCP(t *testing.T) {
	raw := []byte("  sl  local_address rem_address   st\n" +
		"   0: 0100007F:A86C 00000000:0000 0A 00000000:00000000\n" +
		"   1: 0100007F:1F90 0100007F:9C40 01 00000000:00000000\n")
	if !tcpListening(raw, "127.0.0.1:43116") { // 0xA86C
		t.Fatal("listening port not found")
	}
	if tcpListening(raw, "127.0.0.1:8080") { // 0x1F90, ESTABLISHED only
		t.Fatal("established socket counted as listening")
	}
	if tcpListening(raw, "garbage") {
		t.Fatal("bad listen address")
	}
}

func TestOTelUpgradeRestartsASessionOnlyOnce(t *testing.T) {
	t.Setenv("WEZDECK_RELAY_LOG_DIR", t.TempDir())
	now := time.Now()
	card := sessionCard{ID: "otel-once", TmuxPane: "%1", Status: "idle", DeskIdleS: -1,
		Upgrade: &agentUpgrade{Reason: "otel"}}
	list := func() ([]sessionCard, error) { return []sessionCard{card}, nil }
	restarts := 0
	upgradeOneIdleSession(now, list, func(string) (string, error) { restarts++; return "", nil })
	if restarts != 1 || !otelRestartedBefore("otel-once") {
		t.Fatalf("restarts=%d marked=%v", restarts, otelRestartedBefore("otel-once"))
	}
	// once marked, the card no longer gets an otel verdict
	if got := paneOTelMissing("otel-once", "claude", agentProcess{PID: 1}); got != nil {
		t.Fatalf("second otel verdict %+v", got)
	}
}
