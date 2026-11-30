package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

// The relay can connect before the boot restore has populated the pane list.
// Reject reads during that window so clients keep their last complete snapshot.
var sessionRestoreReady atomic.Bool

func checkSessionRestoreReady() error {
	if sessionRestoreReady.Load() || os.Getenv("WEZDECK_TEST_STACK_DIR") != "" {
		return nil
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	const unit = "wezdeck-tmux-restore.service"
	if _, err := os.Lstat(filepath.Join(config, "systemd", "user", "default.target.wants", unit)); os.IsNotExist(err) {
		sessionRestoreReady.Store(true)
		return nil
	} else if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", "--user", "show", unit, "--property=SubState", "--value")
	if os.Getenv("XDG_RUNTIME_DIR") == "" {
		cmd.Env = append(os.Environ(), fmt.Sprintf("XDG_RUNTIME_DIR=/run/user/%d", os.Getuid()))
	}
	out, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("cannot check session restore: %w", err)
	}
	switch strings.TrimSpace(string(out)) {
	case "exited":
		sessionRestoreReady.Store(true)
		return nil
	case "failed":
		return fmt.Errorf("host session restore failed")
	default:
		return fmt.Errorf("host is restoring sessions")
	}
}
