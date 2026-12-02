package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// dotnetEscape mimics System.Text.Json's default encoder, which the Windows
// Runtime uses when it forwards a page's write to the WSL bridge.
func dotnetEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case strings.ContainsRune("\"<>&'+`", r) || r > 127 || r < 32:
			fmt.Fprintf(&b, `\u%04X`, r)
		case r == '\\':
			b.WriteString(`\\`)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func TestDiagSubmitAcceptsDotnetEscapedChunk(t *testing.T) {
	t.Setenv("WEZDECK_RELAY_CONTROL", filepath.Join(t.TempDir(), "relay.sock"))
	r := &relay{}
	defer r.serveControl()()

	// a full 36K-char chunk of snapshot JSON, quote-dense like the real one
	event := `{"kind":"chat-pin","pinned":true,"reason":"翻历史"},`
	chunk := strings.Repeat(event, 36*1024/len([]rune(event))+1)
	chunk = string([]rune(chunk)[:36*1024])
	body := `{"id":"0000000000000000","client":"abcdef0123456789","seq":0,"total":1,"data":"` +
		dotnetEscape(chunk) + `","client_op":"op"}`
	if len(body) <= 48<<10+4096 {
		t.Fatalf("test body %d bytes does not exceed the old cap", len(body))
	}
	_, err := relayControlCall("POST", "/diag/submit", []byte(body), 10*time.Second)
	// passes the client check and reaches the request lookup
	if err == nil || !strings.Contains(err.Error(), "no such diagnostics request") {
		t.Fatalf("want the request lookup error, got %v", err)
	}
}

func TestDiagSubmitReportsTruncatedOrBrokenChunk(t *testing.T) {
	t.Setenv("WEZDECK_RELAY_CONTROL", filepath.Join(t.TempDir(), "relay.sock"))
	r := &relay{}
	defer r.serveControl()()

	_, err := relayControlCall("POST", "/diag/submit", []byte(`{"client":"abcdef0123456789","data":"`), 10*time.Second)
	if err == nil || !strings.Contains(err.Error(), "bad diagnostics chunk") {
		t.Fatalf("want a parse error, got %v", err)
	}
	huge := `{"client":"abcdef0123456789","data":"` + strings.Repeat("x", diagSubmitBodyMax) + `"}`
	_, err = relayControlCall("POST", "/diag/submit", []byte(huge), 10*time.Second)
	if err == nil || !strings.Contains(err.Error(), "over") {
		t.Fatalf("want an over-size error, got %v", err)
	}
}

// A relay replaced by a newer one (blue/green release) must not take the new
// relay's control socket with it when it stops: on 2026-12-02 the outgoing
// relay closed its listener 0.6 ms after the new one bound the path, Go's
// unlink-on-close removed the new socket, and every local diag.pending failed
// with "no such file" until the next restart.
func TestControlSocketSurvivesTheReplacedRelaysCleanup(t *testing.T) {
	t.Setenv("WEZDECK_RELAY_CONTROL", filepath.Join(t.TempDir(), "relay.sock"))
	stopOld := (&relay{}).serveControl()
	stopNew := (&relay{}).serveControl()
	defer stopNew()
	stopOld()
	// a broken chunk: answered by the server without registering a local page
	// (diag.pending would, and leak a client into TestDiagRequestRoundTrip)
	_, err := relayControlCall("POST", "/diag/submit", []byte(`{`), 10*time.Second)
	if err == nil || !strings.Contains(err.Error(), "bad diagnostics chunk") {
		t.Fatalf("the new relay's control socket is gone after the old one stopped: %v", err)
	}
}

// The handoff runs both at once: the old relay's check-then-remove and the
// new one's replace-then-listen ~1 ms apart (2026-12-03 07:36:54). Without
// the shared lock the old remove sometimes lands after the new listen.
func TestControlSocketSurvivesAConcurrentHandoff(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.sock")
	t.Setenv("WEZDECK_RELAY_CONTROL", path)
	stop := (&relay{}).serveControl()
	for i := 0; i < 300; i++ {
		next := make(chan func(), 1)
		go func() { next <- (&relay{}).serveControl() }()
		stop()
		stop = <-next
		if _, err := os.Stat(path); err != nil {
			stop()
			t.Fatalf("handoff %d: the new relay's socket is gone: %v", i, err)
		}
	}
	stop()
}

// whoever removes the active relay's socket path, it listens there again
func TestControlSocketRestoredWhenItsPathIsRemoved(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.sock")
	t.Setenv("WEZDECK_RELAY_CONTROL", path)
	old := controlWatchEvery
	controlWatchEvery = 20 * time.Millisecond
	t.Cleanup(func() { controlWatchEvery = old })
	stop := (&relay{}).serveControl()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		_, err := relayControlCall("POST", "/diag/submit", []byte(`{`), time.Second)
		if err != nil && strings.Contains(err.Error(), "bad diagnostics chunk") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the control socket was not restored: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	stop()
	// the restored socket is this relay's own: removed when it stops
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("a stopped relay left its restored socket behind: %v", err)
	}
}

func TestControlSocketRemovedWhenItsRelayStops(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.sock")
	t.Setenv("WEZDECK_RELAY_CONTROL", path)
	(&relay{}).serveControl()()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("a stopped relay left its control socket behind: %v", err)
	}
}
