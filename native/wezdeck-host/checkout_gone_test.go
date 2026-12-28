package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func TestGoneCheckoutOf(t *testing.T) {
	home := t.TempDir()
	t.Setenv("WEZDECK_ACCESS_LEDGER", filepath.Join(home, "ledger.json"))
	forge := filepath.Join(home, "forge")
	if err := rememberSessionRepo(forge); err != nil {
		t.Fatal(err)
	}
	kept := filepath.Join(home, ".worktrees", "kept", "one")
	for _, dir := range []string{kept, filepath.Join(home, "kept")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	tree := filepath.Join(home, ".worktrees", "forge", "session-0123456789abcdef")
	for _, c := range []struct {
		name, cwd string
		want      goneCheckout
		ok        bool
	}{
		{"worktree", tree, goneCheckout{"forge", forge, tree, true}, true},
		{"as tmux reports it", tree + " (deleted)", goneCheckout{"forge", forge, tree, true}, true},
		{"below the worktree", tree + "/apps/web", goneCheckout{"forge", forge, tree, true}, true},
		{"main checkout subdirectory", forge + "/apps/web", goneCheckout{"forge", forge, forge, true}, true},
		{"worktree gone, repository kept", filepath.Join(home, ".worktrees/kept/two"),
			goneCheckout{"kept", filepath.Join(home, "kept"), filepath.Join(home, ".worktrees/kept/two"), false}, true},
		{"only a subdirectory gone", kept + "/apps", goneCheckout{}, false},
		{"recreated after the pane lost it", kept + " (deleted)", goneCheckout{}, false},
		{"exists", kept, goneCheckout{}, false},
		{"no cwd", "", goneCheckout{}, false},
	} {
		if got, ok := goneCheckoutOf(c.cwd); ok != c.ok || got != c.want {
			t.Errorf("%s: %+v %v, want %+v %v", c.name, got, ok, c.want, c.ok)
		}
	}
}

// the transcript's old directory is gone but the pane sits in one that
// exists: the conversation can still resume there
func TestMovedConversationIsNotStranded(t *testing.T) {
	home, socket, pane, repo, tree, _ := liveGeneratedSessionFixture(t)
	dormantShell(t, socket, pane, home)
	for _, dir := range []string{tree, repo} {
		if err := os.RemoveAll(dir); err != nil {
			t.Fatal(err)
		}
	}
	if cards := listedCards(t); len(cards) != 1 || cards[0].CheckoutGone || cards[0].Cwd != tree {
		t.Fatalf("moved conversation: %+v", cards)
	}
	if !resumablePaneFor("s1") || len(goneRepos()) != 0 {
		t.Fatal("a conversation whose pane has a directory was treated as stranded")
	}
}

func listedCards(t *testing.T) []sessionCard {
	t.Helper()
	reply, err := listSessionsFor(false)
	if err != nil {
		t.Fatal(err)
	}
	return reply.(map[string]any)["sessions"].([]sessionCard)
}

// 2026-12-28: forge was moved into another repository; its sessions kept a
// `session-<hex>` name and answered "session checkout unavailable" when
// archived.
func TestSessionOfDeletedRepositoryCanBeArchived(t *testing.T) {
	for _, dormant := range []bool{false, true} {
		name := map[bool]string{false: "agent running", true: "dormant"}[dormant]
		t.Run(name, func(t *testing.T) {
			_, socket, pane, repo, tree, transcript := liveGeneratedSessionFixture(t)
			if dormant {
				dormantShell(t, socket, pane, tree)
			}
			for _, dir := range []string{tree, repo} {
				if err := os.RemoveAll(dir); err != nil {
					t.Fatal(err)
				}
			}
			forgetGitMeta(tree)
			cards := listedCards(t)
			if len(cards) != 1 || cards[0].Repo != "repo" || cards[0].RepoRoot != repo ||
				cards[0].Worktree != tree || !cards[0].CheckoutGone {
				t.Fatalf("row lost its repository: %+v", cards)
			}
			if resumablePaneFor("s1") {
				t.Fatal("a session without its directory was offered to resume")
			}
			result, err := deleteGroupedSession(json.RawMessage(`{"id":"s1","confirm":true}`))
			if err != nil || result.(map[string]any)["worktree_outcome"] != "archived" ||
				result.(map[string]any)["worktree_reason"] != "checkout_gone" {
				t.Fatalf("archive: %v %v", result, err)
			}
			if _, err := tmux.Command(socket, "display-message", "-p", "-t", pane, "#{pane_id}").Output(); err == nil {
				t.Fatal("the pane survived the archive")
			}
			if _, err := os.Stat(transcript); err != nil {
				t.Fatalf("transcript lost: %v", err)
			}
			if _, listed := rememberedSessionRepos()[repo]; listed {
				t.Fatal("the deleted repository was remembered again")
			}
		})
	}
}

func TestRetireRepoArchivesItsSessionsOnly(t *testing.T) {
	home, _, _, repo, tree, _ := liveGeneratedSessionFixture(t)
	body, _ := json.Marshal(map[string]any{"repo": repo, "confirm": true})
	if _, err := retireRepo(body); err == nil {
		t.Fatal("a repository still on disk was retired")
	}
	if err := os.RemoveAll(tree); err != nil {
		t.Fatal(err)
	}
	forgetGitMeta(tree)
	if got := goneRepos(); len(got) != 0 {
		t.Fatalf("only the worktree is gone, not the repository: %+v", got)
	}
	if err := os.RemoveAll(repo); err != nil {
		t.Fatal(err)
	}
	if got := goneRepos(); len(got) != 1 || got[0] != (goneRepo{Root: repo, Label: "repo", Sessions: 1}) {
		t.Fatalf("gone repositories: %+v", got)
	}
	other, _ := json.Marshal(map[string]any{"repo": filepath.Join(home, "elsewhere"), "confirm": true})
	if reply, err := retireRepo(other); err != nil || reply.(map[string]any)["archived"] != 0 || len(listedCards(t)) != 1 {
		t.Fatalf("another repository's sessions were touched: %v %v", reply, err)
	}
	if _, err := retireRepo(json.RawMessage(`{"repo":"` + repo + `"}`)); err == nil {
		t.Fatal("retired without confirmation")
	}
	reply, err := retireRepo(body)
	if err != nil || reply.(map[string]any)["archived"] != 1 || reply.(map[string]any)["failed"] != 0 {
		t.Fatalf("retire: %v %v", reply, err)
	}
	if got := goneRepos(); len(got) != 0 || !sessionWasClosed("s1") {
		t.Fatalf("still listed after retiring: %+v", got)
	}
}

// the 30 s repository cache outlives a directory removed by the test
func forgetGitMeta(cwd string) {
	gitMetaMu.Lock()
	delete(gitMetaCache, filepath.Clean(cwd))
	gitMetaMu.Unlock()
}
