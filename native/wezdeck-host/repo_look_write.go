package main

// `repo.look.set {repo, text, color, icon}` (write): 我的 › 仓库's avatar
// settings, saved to wezterm-x/local/repos.json under the checkout's name
// (the file a human edits too). icon: "keep" the configured one, "auto"
// (drop it: the repo's own icon, else the name), or "upload" with
// icon_mime / icon_data (base64) — kept under ~/.config/wezdeck/repo-icons/,
// or "text" (`"icon": "none"`: the name even where the repo has an icon).
// An entry left with nothing is removed.

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

var repoIconUploadDir = func() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "wezdeck", "repo-icons")
}

var repoIconExt = map[string]string{
	"image/png": ".png", "image/jpeg": ".jpg", "image/svg+xml": ".svg", "image/webp": ".webp",
}

func setRepoLook(args json.RawMessage) (any, error) {
	var in struct {
		Repo     string `json:"repo"`
		Text     string `json:"text"`
		Color    string `json:"color"`
		Icon     string `json:"icon"`
		IconMime string `json:"icon_mime"`
		IconData string `json:"icon_data"`
	}
	if json.Unmarshal(args, &in) != nil || in.Repo == "" {
		return nil, errors.New("repo.look.set: bad arguments")
	}
	known := false
	for _, r := range knownRepos() {
		if r.Root == in.Repo {
			known = true
			break
		}
	}
	if !known {
		return nil, errors.New("repo.look.set: unknown repository")
	}
	text := strings.TrimSpace(in.Text)
	if len([]rune(text)) > 8 {
		return nil, errors.New("repo.look.set: text is at most 8 characters")
	}
	if in.Color != "" && !repoHexColor.MatchString(in.Color) {
		return nil, errors.New("repo.look.set: color must be #rrggbb")
	}
	path := repoLookConfigPath()
	if path == "" {
		return nil, errors.New("repo.look.set: no config directory")
	}
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return nil, errors.New("repo.look.set: cannot lock repos.json")
	}
	defer unlock()
	cfg := map[string]repoLookConfigEntry{}
	if body, err := os.ReadFile(path); err == nil {
		if json.Unmarshal(body, &cfg) != nil {
			return nil, errors.New("repo.look.set: repos.json is not valid JSON; fix it by hand first")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	name := filepath.Base(in.Repo)
	entry := cfg[name]
	entry.Text, entry.Color = text, strings.ToLower(in.Color)
	switch in.Icon {
	case "", "keep":
	case "auto":
		entry.Icon = ""
	case "text":
		entry.Icon = repoIconNone
	case "upload":
		saved, err := saveRepoIconUpload(name, in.IconMime, in.IconData)
		if err != nil {
			return nil, err
		}
		entry.Icon = saved
	default:
		return nil, errors.New("repo.look.set: icon is keep, auto, text or upload")
	}
	if entry == (repoLookConfigEntry{}) {
		delete(cfg, name)
	} else {
		cfg[name] = entry
	}
	body, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(body, '\n'), 0o644); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, path); err != nil {
		return nil, err
	}
	// the next sessions / repos reply re-resolves this repo
	repoLookMu.Lock()
	delete(repoLookCache, in.Repo)
	repoLookMu.Unlock()
	hostlog.Logf("repo_look", "outcome=set repo=%q icon=%s text=%t color=%t", name, in.Icon, text != "", in.Color != "")
	return map[string]any{"v": 1, "ok": true, "look": repoLookOf(in.Repo, "")}, nil
}

func saveRepoIconUpload(name, mime, data string) (string, error) {
	ext, ok := repoIconExt[mime]
	if !ok {
		return "", errors.New("repo.look.set: icon must be PNG, JPEG, SVG or WebP")
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil || len(raw) == 0 {
		return "", errors.New("repo.look.set: bad icon data")
	}
	if len(raw) > repoIconMaxFile {
		return "", errors.New("repo.look.set: icon is over 2 MiB")
	}
	// it must load as an avatar before it is kept
	if _, err := shrinkRepoIcon("x"+ext, raw); err != nil {
		return "", errors.New("repo.look.set: cannot read the icon: " + err.Error())
	}
	sum := sha256.Sum256(raw)
	dir := repoIconUploadDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, name+"-"+hex.EncodeToString(sum[:4])+ext)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		return "", err
	}
	return path, nil
}
