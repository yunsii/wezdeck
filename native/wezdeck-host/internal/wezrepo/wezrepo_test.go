package wezrepo

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRootOrder(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_WINDOWS_HOME", "")
	t.Setenv("WEZDECK_REPO", "")
	t.Setenv("WEZTERM_CONFIG_REPO", "")
	if got := Root(); got != "" {
		t.Fatalf("nothing set: %q", got)
	}
	if err := os.MkdirAll(filepath.Join(home, ".wezterm-x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".wezterm-x", "repo-root.txt"), []byte(" /from/file \n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := Root(); got != "/from/file" {
		t.Fatalf("repo-root.txt: %q", got)
	}
	t.Setenv("WEZTERM_CONFIG_REPO", "/legacy")
	if got := Root(); got != "/legacy" {
		t.Fatalf("legacy env: %q", got)
	}
	t.Setenv("WEZDECK_REPO", "/repo")
	if got := Root(); got != "/repo" {
		t.Fatalf("WEZDECK_REPO: %q", got)
	}
}
