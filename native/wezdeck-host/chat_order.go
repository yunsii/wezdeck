package main

// Session list row order per repository (`chat_order` on the `sessions`
// reply; `session.order` writes it). A row is a chat — one per worktree —
// keyed the way the web list keys it: repo = repo_root || repo || cwd || id,
// row = worktree || cwd || id. A repository's first sight seeds its list in
// name order (main checkout first, then workstations by their dev-less base
// name); a row seen later appends at the bottom, so a new session lands
// last; a drag rewrites the repository's list. One file shared by every
// device: ~/.local/state/wezdeck/chat-order.json (WEZDECK_CHAT_ORDER).

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const (
	maxChatOrderKeys   = 500
	maxChatOrderKeyLen = 4096
)

type chatOrderFile struct {
	Repos map[string][]string `json:"repos"`
}

func chatOrderPath() string {
	if path := os.Getenv("WEZDECK_CHAT_ORDER"); path != "" {
		return path
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezdeck", "chat-order.json")
}

func readChatOrder(path string) chatOrderFile {
	out := chatOrderFile{Repos: map[string][]string{}}
	body, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	var file chatOrderFile
	if json.Unmarshal(body, &file) == nil && file.Repos != nil {
		out = file
	}
	return out
}

func saveChatOrder(path string, file chatOrderFile) error {
	body, err := json.Marshal(file)
	if err != nil {
		return err
	}
	return writePrivateFile(path, append(body, '\n'))
}

func chatRepoKey(c sessionCard) string {
	for _, key := range []string{c.RepoRoot, c.Repo, c.Cwd} {
		if key != "" {
			return key
		}
	}
	return c.ID
}

func chatRowKey(c sessionCard) string {
	if c.Worktree != "" {
		return c.Worktree
	}
	if c.Cwd != "" {
		return c.Cwd
	}
	return c.ID
}

// chatSeedLess: the main checkout first, then base names as the web titles
// them (a pre-2026-11-25 dev- prefix reads as the bare direction).
func chatSeedLess(root string) func(a, b string) bool {
	label := func(key string) string {
		base := filepath.Base(key)
		if len(base) > 4 && strings.HasPrefix(base, "dev-") {
			base = base[4:]
		}
		return strings.ToLower(base)
	}
	return func(a, b string) bool {
		if (a == root) != (b == root) {
			return a == root
		}
		if la, lb := label(a), label(b); la != lb {
			return la < lb
		}
		return a < b
	}
}

// listedChats: per repository, its row keys and its main checkout.
func listedChats(cards []sessionCard) (map[string][]string, map[string]string) {
	rows := map[string][]string{}
	roots := map[string]string{}
	seen := map[string]bool{}
	for _, c := range cards {
		if c.TicketID != "" {
			continue
		}
		repo, row := chatRepoKey(c), chatRowKey(c)
		if c.RepoRoot != "" {
			roots[repo] = c.RepoRoot
		}
		if seen[repo+"\x00"+row] {
			continue
		}
		seen[repo+"\x00"+row] = true
		rows[repo] = append(rows[repo], row)
	}
	return rows, roots
}

// appendNewChats adds rows the file has not seen, at the bottom of their
// repository (seeded in name order on a repository's first sight).
func appendNewChats(file *chatOrderFile, rows map[string][]string, roots map[string]string) bool {
	changed := false
	for repo, keys := range rows {
		known := map[string]bool{}
		for _, key := range file.Repos[repo] {
			known[key] = true
		}
		var missing []string
		for _, key := range keys {
			if !known[key] {
				missing = append(missing, key)
			}
		}
		if len(missing) == 0 {
			continue
		}
		less := chatSeedLess(roots[repo])
		sort.Slice(missing, func(i, j int) bool { return less(missing[i], missing[j]) })
		list := append(file.Repos[repo], missing...)
		if len(list) > maxChatOrderKeys {
			list = list[len(list)-maxChatOrderKeys:]
		}
		file.Repos[repo] = list
		changed = true
	}
	return changed
}

// chatOrderFor: each listed repository's row order, listed rows only. The
// common poll reads the file and takes no lock; a new row takes the lock.
func chatOrderFor(cards []sessionCard) map[string][]string {
	path := chatOrderPath()
	rows, roots := listedChats(cards)
	file := readChatOrder(path)
	if appendNewChats(&file, rows, roots) {
		if unlock, err := lockPrivateStateFile(path); err == nil {
			file = readChatOrder(path)
			if appendNewChats(&file, rows, roots) {
				if err := saveChatOrder(path, file); err != nil {
					hostlog.Logf("chat_order", "outcome=save_failed err=%q", err.Error())
				} else {
					hostlog.Logf("chat_order", "outcome=appended repos=%d", len(rows))
				}
			}
			unlock()
		}
	}
	out := make(map[string][]string, len(rows))
	for repo, keys := range rows {
		listed := make(map[string]bool, len(keys))
		for _, key := range keys {
			listed[key] = true
		}
		var order []string
		for _, key := range file.Repos[repo] {
			if listed[key] {
				order = append(order, key)
			}
		}
		out[repo] = order
	}
	return out
}

// writeChatOrder (`session.order {repo, keys}`): keys lead the repository's
// list in that order; rows it did not name keep their relative order after.
func writeChatOrder(args json.RawMessage) (any, error) {
	var input struct {
		Repo string   `json:"repo"`
		Keys []string `json:"keys"`
	}
	if json.Unmarshal(args, &input) != nil || input.Repo == "" || len(input.Repo) > maxChatOrderKeyLen ||
		len(input.Keys) == 0 || len(input.Keys) > maxChatOrderKeys {
		return nil, errors.New("session.order: bad arguments")
	}
	for _, key := range input.Keys {
		if key == "" || len(key) > maxChatOrderKeyLen {
			return nil, errors.New("session.order: bad arguments")
		}
	}
	path := chatOrderPath()
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return nil, err
	}
	defer unlock()
	file := readChatOrder(path)
	named := map[string]bool{}
	list := make([]string, 0, len(input.Keys)+len(file.Repos[input.Repo]))
	for _, key := range input.Keys {
		if !named[key] {
			named[key] = true
			list = append(list, key)
		}
	}
	for _, key := range file.Repos[input.Repo] {
		if !named[key] {
			list = append(list, key)
		}
	}
	file.Repos[input.Repo] = list
	if err := saveChatOrder(path, file); err != nil {
		return nil, err
	}
	hostlog.Logf("chat_order", "outcome=updated count=%d", len(input.Keys))
	return map[string]any{"ok": true, "repo": input.Repo, "keys": list}, nil
}
