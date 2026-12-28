package main

// A session outlives its directory: the repository was moved or deleted, or
// its worktree was removed by hand (2026-12-28: forge became
// yuns-love-apps/apps/forge and three forge sessions stayed listed). git
// answers nothing there, so the row was named after the directory
// (`session-<hex>`), lost its avatar, and could not be archived. The path
// alone still says which repository it was; `checkout_gone` says the rest.
//
//   repos        `gone_repos` {root, label, sessions}: such a repository
//                while it still has sessions; apart from `repos`, which are
//                places to start one
//   repo.retire  {repo, confirm} archives all of them: panes closed,
//                transcripts kept, no file touched

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

type goneCheckout struct {
	Repo     string // the main checkout's name
	Root     string // the main checkout, whether or not it still exists
	Tree     string // the directory that is gone
	RootGone bool
}

// pathGone: only a definite "does not exist" counts; an unreadable or
// unmounted path that errors otherwise is left alone.
func pathGone(path string) bool {
	_, err := os.Stat(path)
	return errors.Is(err, os.ErrNotExist)
}

// livePath drops the " (deleted)" the kernel adds to a removed cwd, which
// tmux passes on in pane_current_path.
func livePath(cwd string) string {
	if trimmed := strings.TrimSuffix(cwd, " (deleted)"); trimmed != cwd && pathGone(cwd) {
		return trimmed
	}
	return cwd
}

// goneCheckoutOf: ok when cwd's checkout no longer exists. A linked worktree
// is <parent>/.worktrees/<repo>/<name>; any other path is matched against
// the repositories sessions were created in, else stands for itself.
func goneCheckoutOf(cwd string) (goneCheckout, bool) {
	path := filepath.Clean(livePath(cwd))
	if cwd == "" || !filepath.IsAbs(path) || !pathGone(path) {
		return goneCheckout{}, false
	}
	out := goneCheckout{Root: path, Tree: path}
	if parent, rest, ok := strings.Cut(path, "/.worktrees/"); ok {
		if parts := strings.Split(rest, "/"); len(parts) >= 2 {
			out.Root = filepath.Join(parent, parts[0])
			out.Tree = filepath.Join(parent, ".worktrees", parts[0], parts[1])
		}
	} else {
		best := ""
		for root := range rememberedSessionRepos() {
			if (path == root || strings.HasPrefix(path, root+"/")) && len(root) > len(best) {
				best = root
			}
		}
		if best != "" {
			out.Root, out.Tree = best, best
		}
	}
	// only a subdirectory went: the checkout is still there
	if !pathGone(out.Tree) {
		return goneCheckout{}, false
	}
	out.Repo, out.RootGone = filepath.Base(out.Root), pathGone(out.Root)
	return out, true
}

// sessionCheckoutMeta is gitRepoMeta for a session's row: a vanished checkout
// keeps the repository it belonged to.
func sessionCheckoutMeta(cwd string) (repo, root, tree string, gone bool) {
	if g, ok := goneCheckoutOf(cwd); ok {
		return g.Repo, g.Root, g.Tree, true
	}
	repo, root, tree = gitRepoMeta(livePath(cwd))
	return repo, root, tree, false
}

// paneCheckoutGone: a read-only row shows the directory its transcript
// recorded, but the conversation resumes in its pane's. It is stranded only
// when that one is gone too.
func paneCheckoutGone(paneCwd string) bool {
	_, gone := goneCheckoutOf(paneCwd)
	return gone
}

// goneRepoSessions: listed sessions of repositories whose main checkout is
// gone, by root.
func goneRepoSessions() (map[string][]string, error) {
	reply, err := listSessionsFor(false)
	if err != nil {
		return nil, err
	}
	out := map[string][]string{}
	for _, card := range reply.(map[string]any)["sessions"].([]sessionCard) {
		if card.CheckoutGone && card.TicketID == "" && pathGone(card.RepoRoot) {
			out[card.RepoRoot] = append(out[card.RepoRoot], card.ID)
		}
	}
	return out, nil
}

type goneRepo struct {
	Root     string `json:"root"`
	Label    string `json:"label"`
	Sessions int    `json:"sessions"`
}

// goneRepos: `repos`' gone_repos, by root. The full list is read only when
// some pane sits in a repository that is gone.
func goneRepos() []goneRepo {
	entries, err := liveSessions()
	if err != nil {
		return nil
	}
	found := false
	for _, e := range entries {
		if _, cwd, _, _, _, alive := paneState(e); alive {
			if g, ok := goneCheckoutOf(cwd); ok && g.RootGone {
				found = true
				break
			}
		}
	}
	if !found {
		return nil
	}
	byRoot, err := goneRepoSessions()
	if err != nil {
		hostlog.Logf("repo_retire", "outcome=list_failed err=%q", err)
		return nil
	}
	out := make([]goneRepo, 0, len(byRoot))
	for root, ids := range byRoot {
		out = append(out, goneRepo{Root: root, Label: repoLabelFor(root), Sessions: len(ids)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Root < out[j].Root })
	return out
}

// retireRepo archives every session of a repository that is gone from disk.
// One failure does not stop the rest: the reply counts both, and the
// repository stays listed with what is left.
func retireRepo(args json.RawMessage) (any, error) {
	var request struct {
		Repo    string `json:"repo"`
		Confirm bool   `json:"confirm"`
	}
	if json.Unmarshal(args, &request) != nil || !request.Confirm {
		return nil, errors.New("repo.retire requires confirmation")
	}
	started := time.Now()
	if !filepath.IsAbs(request.Repo) || !pathGone(request.Repo) {
		return nil, errors.New("repo.retire: the repository still exists")
	}
	byRoot, err := goneRepoSessions()
	if err != nil {
		return nil, err
	}
	ids := byRoot[filepath.Clean(request.Repo)]
	archived := []string{}
	failures := []string{}
	for _, id := range ids {
		body, _ := json.Marshal(map[string]any{"id": id, "confirm": true, "keep_worktree": true})
		if _, err := deleteGroupedSession(body); err != nil {
			hostlog.Logf("repo_retire", "repo=%q id=%s outcome=session_failed err=%q", request.Repo, id, err)
			failures = append(failures, err.Error())
			continue
		}
		archived = append(archived, id)
	}
	hostlog.Logf("repo_retire", "repo=%q outcome=done sessions=%d archived=%d failed=%d ms=%d",
		request.Repo, len(ids), len(archived), len(failures), time.Since(started).Milliseconds())
	if len(archived) == 0 && len(failures) > 0 {
		return nil, fmt.Errorf("repo.retire: %s", failures[0])
	}
	return map[string]any{"v": 1, "ok": true, "archived": len(archived), "failed": len(failures)}, nil
}
