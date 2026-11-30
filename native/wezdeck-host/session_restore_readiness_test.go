package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSessionListWaitsForBootRestore(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("WEZDECK_TEST_STACK_DIR", "")
	t.Setenv("PATH", dir)
	t.Setenv("WEZDECK_TEST_RESTORE_STATE", "start")
	sessionRestoreReady.Store(false)
	t.Cleanup(func() { sessionRestoreReady.Store(false) })

	if err := os.WriteFile(filepath.Join(dir, "systemctl"), []byte("#!/bin/sh\nprintf '%s\\n' \"$WEZDECK_TEST_RESTORE_STATE\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	wants := filepath.Join(dir, "systemd", "user", "default.target.wants")
	if err := os.MkdirAll(wants, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../wezdeck-tmux-restore.service", filepath.Join(wants, "wezdeck-tmux-restore.service")); err != nil {
		t.Fatal(err)
	}
	if list, err := listSessions(); err == nil || list != nil {
		t.Fatalf("restore in progress should reject partial list, got %v, %v", list, err)
	}
	t.Setenv("WEZDECK_TEST_RESTORE_STATE", "exited")
	if err := checkSessionRestoreReady(); err != nil {
		t.Fatalf("finished restore should allow session reads: %v", err)
	}
}
