package main

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestScanInotifyUsageGroupsByProgram(t *testing.T) {
	root := t.TempDir()
	write := func(path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(root, "sys", "fs", "inotify", "max_user_instances"), "20\n")
	proc := func(pid int, comm string, inotify, other int) {
		t.Helper()
		dir := filepath.Join(root, strconv.Itoa(pid))
		write(filepath.Join(dir, "comm"), comm+"\n")
		if err := os.MkdirAll(filepath.Join(dir, "fd"), 0o755); err != nil {
			t.Fatal(err)
		}
		for i := 0; i < inotify+other; i++ {
			target := "anon_inode:inotify"
			if i >= inotify {
				target = "/dev/null"
			}
			if err := os.Symlink(target, filepath.Join(dir, "fd", strconv.Itoa(i))); err != nil {
				t.Fatal(err)
			}
		}
	}
	proc(10, "agy", 7, 3)
	proc(11, "agy", 7, 0)
	proc(12, "claude", 1, 5)
	proc(13, "bash", 0, 4)
	usage := scanInotifyUsage(root, os.Getuid(), time.Now())
	if usage.Used != 15 || usage.Limit != 20 || usage.Level != "ok" {
		t.Fatalf("15 of 20 is 75%%, below warn: %+v", usage)
	}
	if len(usage.Top) != 2 || usage.Top[0] != (inotifyGroup{Command: "agy", Processes: 2, Instances: 14}) ||
		usage.Top[1] != (inotifyGroup{Command: "claude", Processes: 1, Instances: 1}) {
		t.Fatalf("groups should name agy first: %+v", usage.Top)
	}
	proc(14, "grok.real", 2, 0)
	if usage := scanInotifyUsage(root, os.Getuid(), time.Now()); usage.Used != 17 || usage.Level != "warn" {
		t.Fatalf("17 of 20 is 85%%, warn: %+v", usage)
	}
	if usage := scanInotifyUsage(root, os.Getuid()+1, time.Now()); usage.Used != 0 {
		t.Fatalf("another user's processes must not count: %+v", usage)
	}
}

func TestInotifyLevel(t *testing.T) {
	for _, c := range []struct {
		used, limit int
		want        string
	}{{102, 128, "ok"}, {103, 128, "warn"}, {121, 128, "warn"}, {122, 128, "crit"}, {5, 0, "ok"}} {
		if got := inotifyLevel(c.used, c.limit); got != c.want {
			t.Fatalf("inotifyLevel(%d, %d) = %s, want %s", c.used, c.limit, got, c.want)
		}
	}
}

func TestReadInotifyUsageMatchesHost(t *testing.T) {
	if _, err := os.Stat("/proc/sys/fs/inotify/max_user_instances"); err != nil {
		t.Skip("no procfs inotify limit")
	}
	usage := readInotifyUsage()
	if usage.Limit <= 0 || usage.Used < 0 || usage.Used > usage.Limit {
		t.Fatalf("implausible host sample: %+v", usage)
	}
}
