package contact

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

type contactSuggestion struct {
	Name        string `json:"name"`
	DefaultName string `json:"default_name,omitempty"`
	Email       string `json:"email,omitempty"`
	Department  string `json:"department,omitempty"`
}

type contactCacheEntry struct {
	At    time.Time
	Items []contactSuggestion
}

type contactFlight struct {
	Done  chan struct{}
	Items []contactSuggestion
	Err   error
}

var contactSuggestCache = struct {
	sync.Mutex
	items       map[string]contactCacheEntry
	flights     map[string]*contactFlight
	verifiedKey string
	verifiedAt  time.Time
	// on disk (store.go): the path loaded, and everyone results named
	loadedFrom string
	people     []storedPerson
}{items: map[string]contactCacheEntry{}, flights: map[string]*contactFlight{}}

func DeviceAllowed(device string) bool {
	if device == "" {
		return false
	}
	_, _, allow := contactPluginPaths()
	if allow == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, allow)
	cmd.Stdin = strings.NewReader(device + "\n")
	out, err := cmd.Output()
	var response struct {
		OK bool `json:"ok"`
	}
	return err == nil && json.Unmarshal(out, &response) == nil && response.OK
}

func contactPluginPaths() (string, string, string) {
	repo := wezrepo.Root()
	registry := os.Getenv("WEZDECK_PLUGIN_REGISTRY")
	if registry == "" && repo != "" {
		registry = filepath.Join(repo, "wezterm-x", "plugins", "registry.generated.json")
	}
	if registry == "" {
		return "", "", ""
	}
	raw, err := os.ReadFile(registry)
	if err != nil {
		return "", "", ""
	}
	var compiled struct {
		Plugins []struct {
			ID       string `json:"id"`
			Enabled  bool   `json:"enabled"`
			Dir      string `json:"dir"`
			Manifest struct {
				CLI map[string]string `json:"cli"`
			} `json:"manifest"`
		} `json:"plugins"`
	}
	if json.Unmarshal(raw, &compiled) != nil {
		return "", "", ""
	}
	for _, plugin := range compiled.Plugins {
		if plugin.ID != "lark-contacts" || !plugin.Enabled || !filepath.IsAbs(plugin.Dir) {
			continue
		}
		suggest := plugin.Manifest.CLI["suggest"]
		status := plugin.Manifest.CLI["status"]
		allow := plugin.Manifest.CLI["allow"]
		for _, rel := range []string{suggest, status, allow} {
			if rel == "" || filepath.IsAbs(rel) || strings.HasPrefix(filepath.Clean(rel), "..") {
				return "", "", ""
			}
		}
		return filepath.Join(plugin.Dir, suggest), filepath.Join(plugin.Dir, status), filepath.Join(plugin.Dir, allow)
	}
	return "", "", ""
}

func Suggest(args json.RawMessage) (any, error) {
	started := time.Now()
	plugin, status, _ := contactPluginPaths()
	if plugin == "" || status == "" {
		contactSuggestCache.Lock()
		contactSuggestCache.items = map[string]contactCacheEntry{}
		contactSuggestCache.verifiedKey = ""
		contactSuggestCache.people = nil
		contactSuggestCache.Unlock()
		return map[string]any{"v": 1, "ok": true, "enabled": false, "items": []contactSuggestion{}}, nil
	}
	var input struct {
		Query  string `json:"query"`
		Locale string `json:"locale"`
		// only what the host already knows: no lark-cli call (the page
		// shows it at once while the full query runs)
		Local bool `json:"local"`
	}
	if err := json.Unmarshal(args, &input); err != nil {
		return nil, errors.New("contact.suggest: invalid arguments")
	}
	query := strings.TrimSpace(input.Query)
	if len([]rune(query)) > 50 || strings.ContainsAny(query, "\r\n\x00") {
		return nil, errors.New("contact.suggest: invalid query")
	}
	if len([]rune(query)) < 2 {
		return map[string]any{"v": 1, "ok": true, "enabled": true, "items": []contactSuggestion{}}, nil
	}
	locale := "en_us"
	if input.Locale != "" && input.Locale != locale {
		return nil, errors.New("contact.suggest: unsupported locale")
	}
	identityKey, err := verifyContactIdentity(status)
	if err != nil {
		return nil, err
	}
	pluginInfo, err := os.Stat(plugin)
	if err != nil {
		return nil, errors.New("contact.suggest: contact plugin is unavailable")
	}
	key := identityKey + "\x00" + plugin + "\x00" +
		fmt.Sprintf("%d:%d", pluginInfo.ModTime().UnixNano(), pluginInfo.Size()) +
		"\x00" + locale + "\x00" + strings.ToLower(query)
	now := time.Now()
	contactSuggestCache.Lock()
	if cached, ok := contactSuggestCache.items[key]; ok && now.Sub(cached.At) < contactCacheTTL(cached.Items) {
		items := append([]contactSuggestion(nil), cached.Items...)
		contactSuggestCache.Unlock()
		hostlog.Logf("contact_suggest", "outcome=cache_hit n=%d local=%t ms=%d", len(items), input.Local, time.Since(started).Milliseconds())
		return map[string]any{"v": 1, "ok": true, "enabled": true, "cached": true, "items": items}, nil
	}
	if input.Local {
		items := localMatchesLocked(query)
		contactSuggestCache.Unlock()
		hostlog.Logf("contact_suggest", "outcome=local n=%d ms=%d", len(items), time.Since(started).Milliseconds())
		return map[string]any{"v": 1, "ok": true, "enabled": true, "cached": true, "local": true, "items": items}, nil
	}
	if flight := contactSuggestCache.flights[key]; flight != nil {
		contactSuggestCache.Unlock()
		<-flight.Done
		if flight.Err != nil {
			return nil, flight.Err
		}
		return map[string]any{"v": 1, "ok": true, "enabled": true, "cached": true, "items": flight.Items}, nil
	}
	flight := &contactFlight{Done: make(chan struct{})}
	contactSuggestCache.flights[key] = flight
	contactSuggestCache.Unlock()

	items, err := runContactPlugin(plugin, query)
	contactSuggestCache.Lock()
	flight.Items, flight.Err = items, err
	delete(contactSuggestCache.flights, key)
	if err == nil {
		contactSuggestCache.items[key] = contactCacheEntry{At: time.Now(), Items: append([]contactSuggestion(nil), items...)}
		evictQueriesLocked()
		rememberPeopleLocked(items, time.Now())
		saveStoreLocked()
	}
	close(flight.Done)
	contactSuggestCache.Unlock()
	if err != nil {
		hostlog.Logf("contact_suggest", "outcome=failed ms=%d", time.Since(started).Milliseconds())
		return nil, err
	}
	hostlog.Logf("contact_suggest", "outcome=queried n=%d ms=%d", len(items), time.Since(started).Milliseconds())
	return map[string]any{"v": 1, "ok": true, "enabled": true, "cached": false, "items": items}, nil
}

func runContactPlugin(plugin, query string) ([]contactSuggestion, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, plugin)
	cmd.Stdin = strings.NewReader(query + "\n")
	out, err := cmd.Output()
	if err != nil {
		return nil, errors.New("contact.suggest: contact plugin failed")
	}
	var response struct {
		OK    bool                `json:"ok"`
		Error string              `json:"error"`
		Items []contactSuggestion `json:"items"`
	}
	if err := json.Unmarshal(out, &response); err != nil || !response.OK {
		return nil, errors.New("contact.suggest: invalid contact plugin response")
	}
	if len(response.Items) > 20 {
		response.Items = response.Items[:20]
	}
	clean := make([]contactSuggestion, 0, len(response.Items))
	for _, item := range response.Items {
		item.Name = strings.TrimSpace(item.Name)
		if item.Name == "" || strings.HasPrefix(item.Name, "ou_") {
			continue
		}
		clean = append(clean, item)
	}
	response.Items = clean
	return response.Items, nil
}

func verifyContactIdentity(status string) (string, error) {
	now := time.Now()
	contactSuggestCache.Lock()
	loadStoreLocked()
	if contactSuggestCache.verifiedKey != "" && now.Sub(contactSuggestCache.verifiedAt) < 15*time.Minute {
		key := contactSuggestCache.verifiedKey
		contactSuggestCache.Unlock()
		return key, nil
	}
	contactSuggestCache.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, status).Output()
	var response struct {
		OK       bool   `json:"ok"`
		Identity string `json:"identity"`
	}
	if err != nil || json.Unmarshal(out, &response) != nil || !response.OK || len(response.Identity) != 64 {
		contactSuggestCache.Lock()
		contactSuggestCache.items = map[string]contactCacheEntry{}
		contactSuggestCache.verifiedKey = ""
		contactSuggestCache.people = nil
		contactSuggestCache.Unlock()
		return "", errors.New("contact.suggest: configured identity is unavailable")
	}
	contactSuggestCache.Lock()
	if contactSuggestCache.verifiedKey != response.Identity {
		contactSuggestCache.items = map[string]contactCacheEntry{}
		contactSuggestCache.people = nil
	}
	contactSuggestCache.verifiedKey = response.Identity
	contactSuggestCache.verifiedAt = now
	saveStoreLocked()
	contactSuggestCache.Unlock()
	return response.Identity, nil
}

func contactCacheTTL(items []contactSuggestion) time.Duration {
	if len(items) == 0 {
		return 5 * time.Minute
	}
	return 24 * time.Hour
}
