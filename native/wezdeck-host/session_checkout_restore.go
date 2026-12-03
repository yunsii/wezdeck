package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// A closed conversation may outlive its checkout. Only a marked, automatically
// created branch can be recreated at the exact path recorded when it closed.
func archivedCheckoutBranch(entry catalogEntry) (string, bool) {
	marker, ok := readSessionArchive(entry.ID)
	base := filepath.Base(entry.Worktree)
	if !ok || !sessionArchiveAvailable(entry.ID, time.Now()) ||
		marker.Repo != entry.RepoRoot || marker.Worktree != entry.Worktree ||
		entry.Cwd != entry.Worktree || !strings.HasPrefix(base, "session-") ||
		!isKnownRepo(entry.RepoRoot) {
		return "", false
	}
	branch := "dev/" + base
	value, err := exec.Command("git", "-C", entry.RepoRoot, "config", "--local", "--get",
		"branch."+branch+".wezdeckAutoCreatedAt").Output()
	if err == nil {
		created, err := strconv.ParseInt(strings.TrimSpace(string(value)), 10, 64)
		if err != nil || created <= 0 || created > marker.ArchivedAt {
			return "", false
		}
	} else if !legacySessionWorktreePath(entry.RepoRoot, entry.Worktree) {
		return "", false
	}
	if err := exec.Command("git", "-C", entry.RepoRoot, "show-ref", "--verify", "--quiet", "refs/heads/"+branch).Run(); err != nil {
		return "", false
	}
	return branch, true
}

func restoreArchivedCheckout(entry catalogEntry) error {
	if _, err := os.Lstat(entry.Worktree); err == nil {
		return errors.New("the original checkout path is already occupied")
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("cannot inspect original checkout path: %w", err)
	}
	branch, ok := archivedCheckoutBranch(entry)
	if !ok {
		return errors.New("the archived checkout is not eligible for restoration")
	}
	unlock, err := lockRepoWorktreeCreation(entry.RepoRoot, 30*time.Second)
	if err != nil {
		return err
	}
	defer unlock()
	if err := checkRepoWorktreeLimit(entry.RepoRoot); err != nil {
		return err
	}
	if _, err := os.Lstat(entry.Worktree); !os.IsNotExist(err) {
		return errors.New("the original checkout path changed before restoration")
	}
	out, err := exec.Command("git", "-C", entry.RepoRoot, "worktree", "add", "--", entry.Worktree, branch).CombinedOutput()
	if err != nil {
		return fmt.Errorf("restore archived checkout: %w: %s", err, strings.TrimSpace(string(out)))
	}
	hostlog.Logf("session_checkout_restore", "outcome=restored session_id=%s worktree=%q", entry.ID, entry.Worktree)
	return nil
}
