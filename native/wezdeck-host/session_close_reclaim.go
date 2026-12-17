package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type closedCheckoutSnapshot struct {
	Head   string
	Status string
	State  string
}

func snapshotClosedCheckout(tree string) (closedCheckoutSnapshot, error) {
	head, err := exec.Command("git", "-C", tree, "rev-parse", "HEAD").Output()
	if err != nil {
		return closedCheckoutSnapshot{}, fmt.Errorf("cannot read checkout HEAD: %w", err)
	}
	status, err := exec.Command("git", "-C", tree, "status", "--porcelain=v1", "-z", "--untracked-files=all").Output()
	if err != nil {
		return closedCheckoutSnapshot{}, fmt.Errorf("cannot read checkout changes: %w", err)
	}
	diff, err := exec.Command("git", "-C", tree, "diff", "--binary", "--no-ext-diff", "--no-textconv", "HEAD").Output()
	if err != nil {
		return closedCheckoutSnapshot{}, fmt.Errorf("cannot read tracked changes: %w", err)
	}
	untracked, err := exec.Command("git", "-C", tree, "ls-files", "-z", "-o", "--exclude-standard").Output()
	if err != nil {
		return closedCheckoutSnapshot{}, fmt.Errorf("cannot list untracked files: %w", err)
	}
	hash := sha256.New()
	_, _ = hash.Write(status)
	_, _ = hash.Write(diff)
	for _, name := range bytes.Split(untracked, []byte{0}) {
		if len(name) == 0 {
			continue
		}
		path := string(name)
		if !filepath.IsLocal(path) {
			return closedCheckoutSnapshot{}, fmt.Errorf("unsafe checkout path %q", path)
		}
		_, _ = hash.Write(name)
		info, err := os.Lstat(filepath.Join(tree, path))
		if err != nil {
			return closedCheckoutSnapshot{}, fmt.Errorf("cannot inspect untracked file: %w", err)
		}
		if info.Mode().IsRegular() {
			file, err := os.Open(filepath.Join(tree, path))
			if err != nil {
				return closedCheckoutSnapshot{}, fmt.Errorf("cannot read untracked file: %w", err)
			}
			_, readErr := io.Copy(hash, file)
			closeErr := file.Close()
			if readErr != nil || closeErr != nil {
				return closedCheckoutSnapshot{}, fmt.Errorf("cannot hash untracked file: %v %v", readErr, closeErr)
			}
		} else if info.Mode()&os.ModeSymlink != 0 {
			target, err := os.Readlink(filepath.Join(tree, path))
			if err != nil {
				return closedCheckoutSnapshot{}, fmt.Errorf("cannot read untracked symlink: %w", err)
			}
			_, _ = hash.Write([]byte(target))
		} else {
			return closedCheckoutSnapshot{}, fmt.Errorf("unsupported untracked file %q", path)
		}
	}
	state, _ := gitIdle(tree)
	return closedCheckoutSnapshot{Head: strings.TrimSpace(string(head)),
		Status: fmt.Sprintf("%x", hash.Sum(nil)), State: state}, nil
}

// A missing or unarchived conversation must keep its original checkout.
func closedSessionCheckoutSafety(id, repo, tree string) string {
	if !ownedSessionWorktree(repo, tree) {
		return "unmanaged"
	}
	home, _ := os.UserHomeDir()
	catalog := buildCatalogFor(home, readCatalogDisk(catalogPath()).Entries, tree)
	found := false
	for _, entry := range catalog {
		if entry.Worktree != tree {
			continue
		}
		if entry.ID == id {
			found = true
			continue
		}
		archived, ok := readSessionArchive(entry.ID)
		if !ok || archived.Repo != repo || archived.Worktree != tree || !sessionArchiveAvailable(entry.ID, time.Now()) {
			return "other_conversation"
		}
	}
	if !found {
		return "transcript_missing"
	}
	live, err := liveSessions()
	if err != nil {
		return "sessions_unavailable"
	}
	for sessionID, entry := range live {
		if sessionID == id {
			continue
		}
		_, cwd, _, _, _, alive := paneState(entry)
		if alive {
			_, _, checkout := gitRepoMeta(cwd)
			if checkout == tree {
				return "other_session"
			}
		}
	}
	return "ready"
}

// Keep a closed conversation restorable before discarding its checkout.
func reclaimClosedSessionWorktree(id, repo, tree string) string {
	return reclaimClosedSessionWorktreeTimed(id, repo, tree, nil)
}

func reclaimClosedSessionWorktreeTimed(id, repo, tree string, phases *phaseTimer) string {
	if reason := closedSessionCheckoutSafety(id, repo, tree); reason != "ready" {
		return reason
	}
	marker, ok := readSessionArchive(id)
	if !ok || marker.Repo != repo || marker.Worktree != tree || !sessionArchiveAvailable(id, time.Now()) {
		return "archive_missing"
	}
	phases.mark("recheck")
	waitForWorktreeRelease(tree, 2*time.Second)
	phases.mark("release_wait")
	return reclaimSessionWorktreeTimed(repo, tree, false, phases)
}
