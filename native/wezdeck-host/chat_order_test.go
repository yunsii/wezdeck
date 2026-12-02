package main

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"
)

func orderCard(id, root, worktree string) sessionCard {
	return sessionCard{ID: id, RepoRoot: root, Repo: filepath.Base(root), Cwd: worktree, Worktree: worktree}
}

func TestChatOrderSeedsByNameThenAppendsNewRowsAtTheBottom(t *testing.T) {
	t.Setenv("WEZDECK_CHAT_ORDER", filepath.Join(t.TempDir(), "chat-order.json"))
	root := "/r/app"
	cards := []sessionCard{
		orderCard("z", root, root+"/.worktrees/zeta"),
		orderCard("d", root, root+"/.worktrees/dev-beta"),
		orderCard("m", root, root),
		orderCard("t", root, root+"/.worktrees/alpha"),
	}
	cards[3].TicketID = "ticket-1" // ticket managers live under 工单
	got := chatOrderFor(cards)[root]
	want := []string{root, root + "/.worktrees/dev-beta", root + "/.worktrees/zeta"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("seed = %v, want %v", got, want)
	}
	// a row seen later lands last, even when its name sorts first
	cards = append(cards, orderCard("a", root, root+"/.worktrees/aaa"))
	got = chatOrderFor(cards)[root]
	want = append(want, root+"/.worktrees/aaa")
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("after new row = %v, want %v", got, want)
	}
	// rows not listed now are left out of the reply but keep their place
	got = chatOrderFor(cards[:1])[root]
	if !reflect.DeepEqual(got, []string{root + "/.worktrees/zeta"}) {
		t.Fatalf("listed only = %v", got)
	}
	if got := chatOrderFor(cards)[root]; !reflect.DeepEqual(got, want) {
		t.Fatalf("order lost a hidden row: %v", got)
	}
}

func TestWriteChatOrderLeadsWithNamedKeysAndKeepsTheRest(t *testing.T) {
	t.Setenv("WEZDECK_CHAT_ORDER", filepath.Join(t.TempDir(), "chat-order.json"))
	root := "/r/app"
	cards := []sessionCard{
		orderCard("m", root, root),
		orderCard("a", root, root+"/.worktrees/a"),
		orderCard("b", root, root+"/.worktrees/b"),
	}
	chatOrderFor(cards)
	args, _ := json.Marshal(map[string]any{"repo": root, "keys": []string{root + "/.worktrees/b", root, root + "/.worktrees/b"}})
	if _, err := writeChatOrder(args); err != nil {
		t.Fatal(err)
	}
	want := []string{root + "/.worktrees/b", root, root + "/.worktrees/a"}
	if got := chatOrderFor(cards)[root]; !reflect.DeepEqual(got, want) {
		t.Fatalf("after drag = %v, want %v", got, want)
	}
	for _, bad := range []string{`{}`, `{"repo":"/r","keys":[]}`, `{"repo":"/r","keys":[""]}`, `nope`} {
		if _, err := writeChatOrder(json.RawMessage(bad)); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
}
