// Package wezrepo locates the WezDeck checkout the host runs from.
package wezrepo

import (
	"os"
	"path/filepath"
	"strings"
)

// Root: WEZDECK_REPO, else WEZTERM_CONFIG_REPO, else the path sync-runtime
// recorded in ~/.wezterm-x/repo-root.txt (or under WEZDECK_WINDOWS_HOME);
// "" when none is set.
func Root() string {
	if value := os.Getenv("WEZDECK_REPO"); value != "" {
		return value
	}
	if value := os.Getenv("WEZTERM_CONFIG_REPO"); value != "" {
		return value
	}
	home, err := os.UserHomeDir()
	if err != nil {
		home = ""
	}
	candidates := []string{}
	if home != "" {
		candidates = append(candidates, filepath.Join(home, ".wezterm-x", "repo-root.txt"))
	}
	if win := os.Getenv("WEZDECK_WINDOWS_HOME"); win != "" {
		candidates = append(candidates, filepath.Join(win, ".wezterm-x", "repo-root.txt"))
	}
	for _, path := range candidates {
		body, err := os.ReadFile(path)
		if err == nil && strings.TrimSpace(string(body)) != "" {
			return strings.TrimSpace(string(body))
		}
	}
	return ""
}
