package hostlog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func withPath(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "logs", "relay.log")
	old := Path
	Path = func() string { return path }
	t.Cleanup(func() { Path = old; SetRelay(nil) })
	return path
}

func read(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// no relay and no Init: each row opens relay.log, owner-only
func TestLogfWithoutSinkAppendsToRelayLog(t *testing.T) {
	path := withPath(t)
	Logf("bridge_rpc", "action=%q ok=%t", "send", true)
	Logf("bridge_rpc", "action=%q err=%q", "send", ErrText(nil))
	got := read(t, path)
	if strings.Count(got, "category=relay event=bridge_rpc ") != 2 || !strings.Contains(got, `action="send" ok=true`) ||
		!strings.Contains(got, `err=""`) {
		t.Fatalf("rows:\n%s", got)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
}

func TestInitKeepsTheFileAndSetRelayTakesOver(t *testing.T) {
	path := withPath(t)
	closeLog := Init()
	Logf("a", "n=%d", 1)
	closeLog()
	var taken []string
	SetRelay(func(event, format string, args ...any) { taken = append(taken, Line(event, format, args...)) })
	Logf("b", "n=%d", 2)
	got := read(t, path)
	if !strings.Contains(got, "event=a n=1") || strings.Contains(got, "event=b") {
		t.Fatalf("relay.log:\n%s", got)
	}
	if len(taken) != 1 || !strings.Contains(taken[0], "category=relay event=b n=2") {
		t.Fatalf("relay got %q", taken)
	}
}

func TestOpenTightensAnOldFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.log")
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	f, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
}

func smallRotation(t *testing.T, bytes int64, backups int) {
	t.Helper()
	oldBytes, oldBackups := RotateBytes, RotateBackups
	RotateBytes, RotateBackups = bytes, backups
	t.Cleanup(func() { RotateBytes, RotateBackups = oldBytes, oldBackups })
}

// a CLI process (no relay, no Init) rotates before its append; backups stop
// at RotateBackups
func TestLogfRotatesRelayLog(t *testing.T) {
	path := withPath(t)
	smallRotation(t, 100, 2)
	for i := 0; i < 20; i++ {
		Logf("row", "i=%d pad=%s", i, strings.Repeat("x", 40))
	}
	for _, p := range []string{path, path + ".1", path + ".2"} {
		if info, err := os.Stat(p); err != nil || info.Size() == 0 || info.Size() > 300 {
			t.Fatalf("%s: %v %v", p, info, err)
		}
	}
	if _, err := os.Stat(path + ".3"); !os.IsNotExist(err) {
		t.Fatalf("a third backup: %v", err)
	}
	if !strings.Contains(read(t, path), "i=19 ") {
		t.Fatal("the newest row is not in relay.log")
	}
}

// a process holding relay.log open rotates it, and follows a rotation done
// by another process, within a second
func TestKeptFileRotatesAndFollows(t *testing.T) {
	path := withPath(t)
	smallRotation(t, 100, 3)
	defer Init()()
	due := func() { mu.Lock(); checkedAt = time.Time{}; mu.Unlock() }

	WriteKept(strings.Repeat("a", 150) + "\n")
	due()
	WriteKept("after own rotation\n")
	if got := read(t, path); got != "after own rotation\n" {
		t.Fatalf("relay.log after rotating: %q", got)
	}
	if !strings.HasPrefix(read(t, path+".1"), "aaa") {
		t.Fatal("the full file is not relay.log.1")
	}

	// another process renames it away
	if err := os.Rename(path, path+".9"); err != nil {
		t.Fatal(err)
	}
	due()
	WriteKept("after theirs\n")
	if got := read(t, path); got != "after theirs\n" {
		t.Fatalf("relay.log after another rotation: %q", got)
	}
}
