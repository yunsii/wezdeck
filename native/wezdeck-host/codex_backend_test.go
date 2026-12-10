package main

import (
	"os"
	"path/filepath"
	"testing"
)

// A codex session whose provider is a gateway in ~/.codex/config.toml
// reports that gateway's host; OpenAI itself and built-in providers report
// nothing (2026-12-10: gateway codex sessions looked official).
func TestCodexBackend(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	config := filepath.Join(home, "config.toml")
	write := func(body string) {
		t.Helper()
		if err := os.WriteFile(config, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(`model_provider = "OpenAI"

[model_providers.OpenAI]
name = "OpenAI"
base_url = "https://test-sub2api.pollodev.com"
env_key = "SECRET"

[model_providers.official]
base_url = "https://api.openai.com/v1"
`)
	rollout := func(name, provider string) string {
		t.Helper()
		path := filepath.Join(home, name+".jsonl")
		line := `{"type":"session_meta","payload":{"model_provider":"` + provider + `"}}` + "\n"
		if err := os.WriteFile(path, []byte(line), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	if got := codexBackend(rollout("gw", "OpenAI")); got != "test-sub2api.pollodev.com" {
		t.Fatalf("gateway: %q", got)
	}
	// ids are case-sensitive: "openai" is codex's built-in OpenAI
	if got := codexBackend(rollout("ci", "openai")); got != "" {
		t.Fatalf("built-in openai: %q", got)
	}
	if got := codexBackend(rollout("off", "official")); got != "" {
		t.Fatalf("official endpoint: %q", got)
	}
	if got := codexBackend(rollout("builtin", "oss")); got != "" {
		t.Fatalf("built-in provider: %q", got)
	}
	// no session_meta: the config's default provider
	missing := filepath.Join(home, "missing.jsonl")
	if got := codexBackend(missing); got != "test-sub2api.pollodev.com" {
		t.Fatalf("default provider: %q", got)
	}
	// the config changes: re-read (size differs, so mtime granularity does not matter)
	write(`model_provider = "openai"` + "\n")
	if got := codexBackend(missing); got != "" {
		t.Fatalf("after switching back to OpenAI: %q", got)
	}
}
