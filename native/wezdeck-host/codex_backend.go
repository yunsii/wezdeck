package main

// Where a codex session's requests go. Codex has one launcher profile
// (`codex`); a gateway is set in ~/.codex/config.toml (`model_provider` →
// `[model_providers.<id>] base_url`), so the profile name cannot say it and
// the list showed gateway sessions as official OpenAI. The session's own
// rollout names its provider (first line, `session_meta`); the config names
// that provider's address. Only the address's host leaves this file — never
// keys or headers. The config is read as it is now: a session started before
// the config changed shows the new address.

import (
	"bufio"
	"encoding/json"
	"io"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/BurntSushi/toml"
)

// official codex endpoints: no badge
var codexOfficialHosts = []string{"openai.com", "chatgpt.com"}

type codexConfigCache struct {
	path     string
	mtime    time.Time
	size     int64
	provider string
	urls     map[string]string
}

var (
	codexConfigMu sync.Mutex
	codexConfig   codexConfigCache
)

// codexProviders: the config's default provider and each provider's
// base_url, re-read only when the file changes.
func codexProviders() (string, map[string]string) {
	path := codexConfigPath()
	info, err := os.Stat(path)
	codexConfigMu.Lock()
	defer codexConfigMu.Unlock()
	if err != nil {
		codexConfig = codexConfigCache{path: path}
		return "", nil
	}
	if codexConfig.path == path && codexConfig.mtime.Equal(info.ModTime()) && codexConfig.size == info.Size() {
		return codexConfig.provider, codexConfig.urls
	}
	var cfg struct {
		ModelProvider  string `toml:"model_provider"`
		ModelProviders map[string]struct {
			BaseURL string `toml:"base_url"`
		} `toml:"model_providers"`
	}
	urls := map[string]string{}
	if _, err := toml.DecodeFile(path, &cfg); err == nil {
		for id, p := range cfg.ModelProviders {
			urls[id] = p.BaseURL
		}
	}
	codexConfig = codexConfigCache{path: path, mtime: info.ModTime(), size: info.Size(), provider: cfg.ModelProvider, urls: urls}
	return cfg.ModelProvider, urls
}

var codexSessionProviders sync.Map // rollout path → provider id

// codexSessionProvider: the rollout's `session_meta.payload.model_provider`
// (its first line never changes, so it is read once per path).
func codexSessionProvider(path string) string {
	if v, ok := codexSessionProviders.Load(path); ok {
		return v.(string)
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	line, err := bufio.NewReader(io.LimitReader(f, 64<<10)).ReadBytes('\n')
	if err != nil && err != io.EOF {
		return ""
	}
	var meta struct {
		Type    string `json:"type"`
		Payload struct {
			ModelProvider string `json:"model_provider"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &meta) != nil || meta.Type != "session_meta" {
		return ""
	}
	codexSessionProviders.Store(path, meta.Payload.ModelProvider)
	return meta.Payload.ModelProvider
}

// codexBackend: the gateway host a codex session talks to, "" for OpenAI
// itself (or when it cannot tell).
func codexBackend(rollout string) string {
	def, urls := codexProviders()
	id := codexSessionProvider(rollout)
	if id == "" {
		id = def
	}
	// ids are case-sensitive in codex: a custom "OpenAI" is not the
	// built-in "openai"
	base, ok := urls[id]
	if !ok {
		// a built-in provider (openai, oss, …): no address of its own here
		return ""
	}
	return gatewayHost(base)
}

// gatewayHost: a base URL's host unless it is an official endpoint.
func gatewayHost(base string) string {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil || u.Hostname() == "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	for _, official := range codexOfficialHosts {
		if host == official || strings.HasSuffix(host, "."+official) {
			return ""
		}
	}
	return host
}
