package main

import (
	"os"
	"testing"
	"time"
)

// captured from a Claude Code 2.1.334 pane launched with
// --permission-mode bypassPermissions, 80 columns (wrapped lines)
const claudeBypassScreen = `────────────────────────────────────────────────────────
  WARNING: Claude Code running in Bypass Permissions mode
  In Bypass Permissions mode, Claude Code will not ask for your approval
  before running potentially dangerous commands.
  By proceeding, you accept all responsibility for actions taken while running
  in Bypass Permissions mode.
  https://code.claude.com/docs/en/security
  ❯ No, exit
    Yes, I accept
  Enter to confirm · Esc to cancel
`

func TestDetectStartupBlocker(t *testing.T) {
	if got := detectStartupBlocker(claudeBypassScreen); got != "claude_bypass_confirm" {
		t.Fatalf("bypass dialog: got %q", got)
	}
	idle := "● done\n─────\n❯ \n─────\n  Opus 5.5  ctx:15%\n  ⏵⏵ auto mode on (shift+tab to cycle)\n"
	if got := detectStartupBlocker(idle); got != "" {
		t.Fatalf("idle composer: got %q", got)
	}
	// a transcript that merely quotes the dialog's title is no dialog
	quoted := "● Claude shows \"Bypass Permissions mode\" on start\n❯ \n"
	if got := detectStartupBlocker(quoted); got != "" {
		t.Fatalf("quoted title: got %q", got)
	}
}

func TestProcessStartIsRecent(t *testing.T) {
	started, ok := processStart(os.Getpid())
	if !ok {
		t.Skip("no /proc")
	}
	age := time.Since(started)
	if age < 0 || age > 10*time.Minute {
		t.Fatalf("test process dated %s ago", age)
	}
}
