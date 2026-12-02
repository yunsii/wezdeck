package main

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A launcher that exits at once must fail the wait at once: tmux answers
// display-message for a pane that is gone with exit 0 and an empty line, and
// the wait used to sit out its whole limit (12 s for session.switch).
func TestWaitAgentReadyFailsFastWhenThePaneCloses(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux unavailable")
	}
	socket := filepath.Join("/tmp", "wd-ready-"+newDiagID())
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", socket, "kill-server").Run() })
	if out, err := exec.Command("tmux", "-S", socket, "new-session", "-d", "-s", "w", "-x", "80", "-y", "20", "cat").CombinedOutput(); err != nil {
		t.Fatalf("tmux: %s: %v", out, err)
	}
	out, err := exec.Command("tmux", "-S", socket, "new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "w:", "sh", "-c", "exit 1").Output()
	if err != nil {
		t.Fatal(err)
	}
	pane := strings.TrimSpace(string(out))
	started := time.Now()
	_, err = waitAgentReadyDetailed(socket, pane, 10*time.Second)
	if err == nil || !strings.Contains(err.Error(), "closed") {
		t.Fatalf("closed pane was not reported: %v", err)
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("closed pane took %v to report", elapsed)
	}
}
