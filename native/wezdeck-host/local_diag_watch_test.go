package main

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"time"
)

// relay side: /diag/wait answers once the request count moves, and at once
// when the caller's count is stale (a restarted relay counts from 0 again)
func TestLocalWaitGen(t *testing.T) {
	localMu.Lock()
	now := localGen
	localMu.Unlock()
	if got := localWaitGen(now+100, time.Second); got != now {
		t.Fatalf("stale caller: %d, want %d at once", got, now)
	}
	started := time.Now()
	if got := localWaitGen(now, 100*time.Millisecond); got != now || time.Since(started) < 90*time.Millisecond {
		t.Fatalf("nothing new: %d after %v", got, time.Since(started))
	}
	done := make(chan uint64, 1)
	go func() { done <- localWaitGen(now, 5*time.Second) }()
	time.Sleep(20 * time.Millisecond)
	wakeLocalPages()
	select {
	case got := <-done:
		if got != now+1 {
			t.Fatalf("woken with %d, want %d", got, now+1)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the wait was not woken by a new request")
	}
}

// local entry side: a new request on the relay nudges the pages once; the
// first answer only syncs the count
func TestWatchLocalDiagNudgesOnNewRequest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.sock")
	t.Setenv("WEZDECK_RELAY_CONTROL", path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/diag/wait", serveDiagWait)
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	nudged := make(chan string, 4)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go watchLocalDiag(ctx, func(kind string) { nudged <- kind }, slog.New(slog.NewTextHandler(io.Discard, nil)))
	time.Sleep(200 * time.Millisecond) // synced and waiting
	select {
	case kind := <-nudged:
		t.Fatalf("nudged %q before any request", kind)
	default:
	}
	wakeLocalPages()
	select {
	case kind := <-nudged:
		if kind != "diag" {
			t.Fatalf("nudge %q", kind)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no nudge after a new request")
	}
}
