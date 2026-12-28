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
	return newArchiveProbe().branch(entry)
}

// archiveProbe answers for many conversations with one read of each marker,
// one repository scan and two git calls per repository. Asked one by one, 45
// archived conversations took 7.4 s of every search (2026-12-28).
type archiveProbe struct {
	now     time.Time
	markers map[string]*sessionArchiveMarker // nil: none, or past its period
	known   map[string]bool
	repos   map[string]archiveRepo
}

type archiveRepo struct {
	created map[string]string // branch → wezdeckAutoCreatedAt
	heads   map[string]bool
}

func newArchiveProbe() *archiveProbe {
	return &archiveProbe{now: time.Now(), markers: map[string]*sessionArchiveMarker{},
		repos: map[string]archiveRepo{}}
}

func (p *archiveProbe) marker(id string) *sessionArchiveMarker {
	found, read := p.markers[id]
	if !read {
		if m, ok := readSessionArchive(id); ok && m.available(p.now) {
			found = &m
		}
		p.markers[id] = found
	}
	return found
}

func (p *archiveProbe) knownRepo(root string) bool {
	if p.known == nil {
		p.known = map[string]bool{}
		for _, r := range knownRepos() {
			p.known[r.Root] = true
		}
	}
	return root != "" && p.known[root]
}

func (p *archiveProbe) repo(root string) archiveRepo {
	if found, ok := p.repos[root]; ok {
		return found
	}
	repo := archiveRepo{created: map[string]string{}, heads: map[string]bool{}}
	out, _ := exec.Command("git", "-C", root, "config", "--local", "--get-regexp",
		`^branch\..*\.wezdeckautocreatedat$`).Output()
	for _, line := range strings.Split(string(out), "\n") {
		key, value, ok := strings.Cut(line, " ")
		if ok && len(key) > len("branch..wezdeckautocreatedat") {
			repo.created[key[len("branch."):len(key)-len(".wezdeckautocreatedat")]] = strings.TrimSpace(value)
		}
	}
	out, _ = exec.Command("git", "-C", root, "for-each-ref", "--format=%(refname)", "refs/heads/dev/").Output()
	for _, ref := range strings.Fields(string(out)) {
		repo.heads[strings.TrimPrefix(ref, "refs/heads/")] = true
	}
	p.repos[root] = repo
	return repo
}

func (p *archiveProbe) branch(entry catalogEntry) (string, bool) {
	marker := p.marker(entry.ID)
	base := filepath.Base(entry.Worktree)
	if marker == nil || marker.Repo != entry.RepoRoot || marker.Worktree != entry.Worktree ||
		entry.Cwd != entry.Worktree || !strings.HasPrefix(base, "session-") ||
		!p.knownRepo(entry.RepoRoot) {
		return "", false
	}
	branch, repo := "dev/"+base, p.repo(entry.RepoRoot)
	if value, ok := repo.created[branch]; ok {
		created, err := strconv.ParseInt(value, 10, 64)
		if err != nil || created <= 0 || created > marker.ArchivedAt {
			return "", false
		}
	} else if !legacySessionWorktreePath(entry.RepoRoot, entry.Worktree) {
		return "", false
	}
	return branch, repo.heads[branch]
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
