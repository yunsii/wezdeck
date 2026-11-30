package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const defaultRepoWorktreeLimit = 64

func lockRepoWorktreeCreation(repo string, timeout time.Duration) (func(), error) {
	deadline := time.Now().Add(timeout)
	for {
		unlock, err := lockSessionWorktree(repo)
		if err == nil {
			return unlock, nil
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, err
		}
		if time.Now().After(deadline) {
			return nil, fmt.Errorf("repository worktree creation is busy: %w", err)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func repoWorktreeLimit() (int, error) {
	raw := strings.TrimSpace(os.Getenv("WEZDECK_REPO_WORKTREE_LIMIT"))
	if raw == "" {
		return defaultRepoWorktreeLimit, nil
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 || limit > 10000 {
		return 0, fmt.Errorf("WEZDECK_REPO_WORKTREE_LIMIT must be an integer from 1 to 10000")
	}
	return limit, nil
}

func checkRepoWorktreeLimit(repo string) error {
	limit, err := repoWorktreeLimit()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", repo, "worktree", "list", "--porcelain").Output()
	if err != nil {
		return fmt.Errorf("cannot count repository worktrees: %w", err)
	}
	count := 0
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "worktree ") && filepath.Clean(strings.TrimPrefix(line, "worktree ")) != filepath.Clean(repo) {
			count++
		}
	}
	if count >= limit {
		return fmt.Errorf("repository worktree limit reached (%d/%d); archive and remove an unused checkout before creating another", count, limit)
	}
	return nil
}
