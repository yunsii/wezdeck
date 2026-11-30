package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const autoReclaimInterval = 24 * time.Hour

func markAutoCreatedWorktree(tree, branch string, at time.Time) error {
	if !filepath.IsAbs(tree) || !strings.HasPrefix(filepath.Base(tree), "session-") ||
		!strings.HasPrefix(branch, "dev/session-") {
		return fmt.Errorf("not an automatic session worktree")
	}
	current, err := exec.Command("git", "-C", tree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
	if err != nil || strings.TrimSpace(string(current)) != branch {
		return fmt.Errorf("automatic worktree branch changed")
	}
	return exec.Command("git", "-C", tree, "config", "--local",
		"branch."+branch+".wezdeckAutoCreatedAt", strconv.FormatInt(at.UnixMilli(), 10)).Run()
}

func autoCreatedWorktreeAt(tree string) (time.Time, bool) {
	if !filepath.IsAbs(tree) || !strings.HasPrefix(filepath.Base(tree), "session-") || !managedSessionBranch(tree) {
		return time.Time{}, false
	}
	branch, err := exec.Command("git", "-C", tree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
	if err != nil {
		return time.Time{}, false
	}
	name := strings.TrimSpace(string(branch))
	if !strings.HasPrefix(name, "dev/session-") {
		return time.Time{}, false
	}
	value, err := exec.Command("git", "-C", tree, "config", "--local", "--get", "branch."+name+".wezdeckAutoCreatedAt").Output()
	if err != nil {
		return time.Time{}, false
	}
	ms, err := strconv.ParseInt(strings.TrimSpace(string(value)), 10, 64)
	return time.UnixMilli(ms), err == nil && ms > 0
}

func archivedWorktreeCandidates(now time.Time, catalog map[string]catalogEntry) map[string]string {
	files, err := os.ReadDir(attentionFile() + ".closed-sessions")
	if err != nil {
		return nil
	}
	type candidate struct {
		repo   string
		newest time.Time
	}
	groups := map[string]candidate{}
	for _, file := range files {
		marker, ok := readSessionArchive(file.Name())
		if !ok || marker.Repo == "" || marker.Worktree == "" {
			continue
		}
		at := time.UnixMilli(marker.ArchivedAt)
		group := groups[marker.Worktree]
		if at.After(group.newest) {
			group = candidate{repo: marker.Repo, newest: at}
		}
		groups[marker.Worktree] = group
	}
	out := map[string]string{}
	for tree, group := range groups {
		if group.newest.After(now) || now.Sub(group.newest) < sessionArchivePeriod {
			continue
		}
		created, marked := autoCreatedWorktreeAt(tree)
		if !marked || created.After(now) || now.Sub(created) < sessionArchivePeriod {
			continue
		}
		_, root, worktree := gitRepoMeta(tree)
		if root != group.repo || worktree != tree || !isKnownRepo(root) {
			continue
		}
		eligible := true
		for _, entry := range catalog {
			if entry.Worktree == tree && (!sessionWasClosed(entry.ID) || sessionArchiveAvailable(entry.ID, now)) {
				eligible = false
				break
			}
		}
		if eligible {
			out[tree] = root
		}
	}
	return out
}

func autoReclaimArchivedWorktrees(ctx context.Context, now time.Time) {
	if os.Getenv("WEZDECK_AUTO_RECLAIM") == "0" || os.Getenv("WEZDECK_TEST_STACK_DIR") != "" {
		return
	}
	home, _ := os.UserHomeDir()
	previous := readCatalogDisk(catalogPath()).Entries
	catalog := buildCatalog(home, previous)
	for tree, repo := range archivedWorktreeCandidates(now, catalog) {
		if ctx.Err() != nil {
			return
		}
		unlock, err := lockSessionWorktree(tree)
		if err != nil {
			relayLogf("worktree_auto_reclaim", "outcome=skipped reason=lock worktree=%q", tree)
			continue
		}
		newJobsMu.Lock()
		busy := reusing[tree] != ""
		newJobsMu.Unlock()
		outcome := "busy"
		if !busy {
			outcome = reclaimSessionWorktree(repo, tree, false)
		}
		unlock()
		relayLogf("worktree_auto_reclaim", "outcome=%s worktree=%q", outcome, tree)
	}
}

func runAutoReclaimSessionWorktrees(ctx context.Context) {
	autoReclaimArchivedWorktrees(ctx, time.Now())
	ticker := time.NewTicker(autoReclaimInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case at := <-ticker.C:
			autoReclaimArchivedWorktrees(ctx, at)
		}
	}
}
