package hostlog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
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
