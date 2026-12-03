package main

// Repository worktree capacity on the `sessions` reply (`repo_capacity`):
// for each repository in the list, how many linked checkouts it holds against
// WEZDECK_REPO_WORKTREE_LIMIT (session_worktree_limit.go), present only once
// it is near the limit so the web console can warn on the repository header
// before 新会话 / 恢复 start failing. Counts reuse repoWorktrees' 30 s cache
// (session_env.go), so a poll adds no git call within that window.

import (
	"path/filepath"
	"sync"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

type repoCapacity struct {
	Count int    `json:"count"`
	Limit int    `json:"limit"`
	Level string `json:"level"` // warn | full
}

var (
	repoCapacityMu   sync.Mutex
	repoCapacityLast = map[string]string{} // repo root → last logged level
)

// repoCapacityLevel: "full" at the limit, "warn" from 80 % (or the last 2
// slots for small limits), "" below.
func repoCapacityLevel(count, limit int) string {
	switch {
	case limit <= 0:
		return ""
	case count >= limit:
		return "full"
	case count*5 >= limit*4 || limit-count <= 2:
		return "warn"
	}
	return ""
}

func countLinkedWorktrees(list []worktreeInfo, root string) int {
	n := 0
	for _, w := range list {
		if filepath.Clean(w.Path) != filepath.Clean(root) {
			n++
		}
	}
	return n
}

func repoCapacities(cards []sessionCard) map[string]repoCapacity {
	limit, err := repoWorktreeLimit()
	if err != nil {
		return nil
	}
	out := map[string]repoCapacity{}
	seen := map[string]bool{}
	for _, c := range cards {
		root := c.RepoRoot
		if root == "" || seen[root] {
			continue
		}
		seen[root] = true
		list := repoWorktrees(root)
		if list == nil {
			continue
		}
		count := countLinkedWorktrees(list, root)
		level := repoCapacityLevel(count, limit)
		noteRepoCapacity(root, level, count, limit)
		if level != "" {
			out[root] = repoCapacity{Count: count, Limit: limit, Level: level}
		}
	}
	return out
}

// noteRepoCapacity logs one row per level change (not per poll).
func noteRepoCapacity(root, level string, count, limit int) {
	repoCapacityMu.Lock()
	prev, known := repoCapacityLast[root]
	repoCapacityLast[root] = level
	repoCapacityMu.Unlock()
	if known && prev == level || !known && level == "" {
		return
	}
	hostlog.Logf("repo_capacity", "repo=%q level=%q prev=%q count=%d limit=%d", root, level, prev, count, limit)
}
