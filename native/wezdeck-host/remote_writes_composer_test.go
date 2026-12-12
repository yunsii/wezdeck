package main

import "testing"

// the screen of the 2026-12-12 session whose answers all timed out
const composerBlockedScreen = ` ⚠ Claude Code will automatically block this request in 0:42, to avoid holding
 up an unattended session


 Do you want to proceed?
 ❯ 1. Yes
   2. No
 ↑ 19 more lines
  Send or clear your message to answer · ctrl+s to stash

────────────────────────────────────────────────────────────────────────────────
❯ 111
────────────────────────────────────────────────────────────────────────────────
  Opus 5.5  ctx:49%
  ⏵⏵ auto mode on (shift+tab to cycle)
`

func TestComposerBlocksAnswer(t *testing.T) {
	draft, blocked := composerBlocksAnswer(composerBlockedScreen)
	if !blocked || draft != "111" {
		t.Fatalf("got %q %v, want \"111\" true", draft, blocked)
	}
	plain := ` Do you want to proceed?
 ❯ 1. Yes
   2. No
 tab to amend · esc to cancel
`
	if _, blocked := composerBlocksAnswer(plain); blocked {
		t.Fatal("an ordinary dialog must not be refused")
	}
}
