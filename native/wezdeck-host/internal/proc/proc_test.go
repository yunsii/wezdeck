package proc

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestParsePsTable(t *testing.T) {
	got := parsePsTable("  1     0\n 42     1\n 43     1\nbad line\n 44    42\n")
	want := map[int][]int{0: {1}, 1: {42, 43}, 42: {44}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestParseLsofCwds(t *testing.T) {
	out := "p1\nfcwd\nn/\np42\nfcwd\nn/Users/me/work tree\np43\nfcwd\nnrelative-ignored\n"
	got := parseLsofCwds(out)
	want := []string{"/", "/Users/me/work tree"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestCommName(t *testing.T) {
	if got := commName("/bin/zsh\n"); got != "zsh" {
		t.Fatalf("got %q", got)
	}
	if got := commName("sleep"); got != "sleep" {
		t.Fatalf("got %q", got)
	}
}

// TestLiveProcessTree exercises the real backend (Linux /proc, macOS ps and
// lsof) against a shell that waits on a sleep child inside a temp dir.
func TestLiveProcessTree(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("no process-table backend on " + runtime.GOOS)
	}
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	shell := exec.Command("sh", "-c", "sleep 30 & wait")
	shell.Dir = dir
	if err := shell.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = shell.Process.Kill()
		_ = shell.Wait()
	})

	var sleepPID int
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		var kids []int
		kids, err = Children(shell.Process.Pid)
		if err == nil && len(kids) == 1 {
			sleepPID = kids[0]
			break
		}
	}
	if sleepPID == 0 {
		t.Fatal("sleep child never showed up")
	}
	t.Cleanup(func() {
		if p, err := os.FindProcess(sleepPID); err == nil {
			_ = p.Kill()
		}
	})
	// the child is visible right after fork, still named after the shell,
	// until it execs sleep
	var name string
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if name, err = Comm(sleepPID); err == nil && name == "sleep" {
			break
		}
	}
	if name != "sleep" {
		t.Fatalf("Comm = %q, %v", name, err)
	}
	if args, err := Argv(sleepPID); err != nil || strings.Join(args, " ") != "sleep 30" {
		t.Fatalf("Argv = %q, %v", args, err)
	}
	var walked []int
	Descendants(shell.Process.Pid, 64, func(pid int) bool {
		walked = append(walked, pid)
		return false
	})
	if !reflect.DeepEqual(walked, []int{shell.Process.Pid, sleepPID}) {
		t.Fatalf("Descendants = %v", walked)
	}
	cwds, err := Cwds()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, cwd := range cwds {
		found = found || cwd == dir
	}
	if !found {
		t.Fatalf("Cwds missing %s", dir)
	}
}
