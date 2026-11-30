package main

import (
	"os"
	"time"
)

// Keep a closed conversation restorable before discarding its checkout.
func reclaimClosedSessionWorktree(id, repo, tree string) string {
	if !ownedSessionWorktree(repo, tree) {
		return "unmanaged"
	}
	marker, ok := readSessionArchive(id)
	if !ok || marker.Repo != repo || marker.Worktree != tree || !sessionArchiveAvailable(id, time.Now()) {
		return "archive_missing"
	}
	home, _ := os.UserHomeDir()
	catalog := buildCatalog(home, readCatalogDisk(catalogPath()).Entries)
	found := false
	for _, entry := range catalog {
		if entry.Worktree != tree {
			continue
		}
		if entry.ID == id {
			found = true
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
	waitForWorktreeRelease(tree, 2*time.Second)
	return reclaimSessionWorktree(repo, tree, false)
}
