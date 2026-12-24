package main

// 在此组新建会话 keeps the group but not the directory: one agent session per
// worktree (scripts/runtime/agent-worktree-guard.sh). The new session gets
// its own generated `session-*` checkout cut from the anchor's current commit
// — so every session of a group (the six drivers of Web 调试验收) runs the
// same code — and the group's name as that checkout's description, which is
// what makes it a member of the group. It is an ordinary generated checkout:
// 处理完 / 归档 recycle it like any other.

import (
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// groupName is the name a new member joins under: the one asked for, else
// the anchor checkout's own description.
func anchorGroupName(repo, anchorTree, asked string) string {
	if asked != "" {
		return asked
	}
	branch, err := exec.Command("git", "-C", anchorTree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
	if err != nil {
		return ""
	}
	return checkoutDescription(repo, anchorTree, strings.TrimSpace(string(branch)))
}

// nameAnchorGroup: the first member names the group, and the anchor joins it
// — its checkout gets the name when it has none (a description already there
// is the anchor's own purpose and stays).
func nameAnchorGroup(repo, anchorTree, group string) bool {
	if group == "" {
		return false
	}
	out, err := exec.Command("git", "-C", anchorTree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
	if err != nil {
		return false
	}
	branch := strings.TrimSpace(string(out))
	if own := checkoutDescription(repo, anchorTree, branch); own != "" {
		return own == group
	}
	if err := exec.Command("git", "-C", repo, "config", "branch."+branch+".description", group).Run(); err != nil {
		hostlog.Logf("session_group_name", "worktree=%q outcome=failed err=%q", anchorTree, err)
		return false
	}
	worktreeDescMu.Lock()
	delete(worktreeDescCache, repo)
	worktreeDescMu.Unlock()
	return true
}

func createGroupCheckout(repo, anchorTree, group string) (string, error) {
	started := time.Now()
	unlock, err := lockRepoWorktreeCreation(repo, 30*time.Second)
	if err != nil {
		return "", err
	}
	defer unlock()
	if err := checkRepoWorktreeLimit(repo); err != nil {
		return "", err
	}
	head, err := exec.Command("git", "-C", anchorTree, "rev-parse", "HEAD").Output()
	if err != nil {
		return "", errors.New("cannot read the source session's commit")
	}
	name := "session-" + newDiagID()
	tree := filepath.Join(filepath.Dir(repo), ".worktrees", filepath.Base(repo), name)
	branch := "dev/" + name
	if out, err := exec.Command("git", "-C", repo, "worktree", "add", "-q", "-b", branch, "--no-track",
		tree, strings.TrimSpace(string(head))).CombinedOutput(); err != nil {
		return "", fmt.Errorf("create the worktree: %s", strings.TrimSpace(string(out)))
	}
	if err := markAutoCreatedWorktree(tree, branch, time.Now()); err != nil {
		hostlog.Logf("session_group_new", "worktree=%q outcome=mark_failed err=%q", tree, err)
	}
	if group != "" {
		// the branch description is the group (git config is shared by the
		// repository's checkouts; same key wt_workstation_set_description writes)
		if err := exec.Command("git", "-C", repo, "config", "branch."+branch+".description", group).Run(); err != nil {
			hostlog.Logf("session_group_name", "worktree=%q outcome=failed err=%q", tree, err)
		}
		worktreeDescMu.Lock()
		delete(worktreeDescCache, repo)
		worktreeDescMu.Unlock()
	}
	hostlog.Logf("session_group_new", "worktree=%q outcome=checkout_created base=%s ms=%d",
		tree, strings.TrimSpace(string(head))[:12], time.Since(started).Milliseconds())
	return tree, nil
}
