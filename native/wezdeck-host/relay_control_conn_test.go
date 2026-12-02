package main

import (
	"net"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// The bridge asks the relay over its control socket on every local page's
// diagnostics poll (every 3 s). Each call used to build its own Transport,
// whose keep-alive connection then sat idle forever in a pool nobody used
// again: ~9000 open sockets on each side after 7 h (2026-12-03).
func TestRelayControlCallsReuseOneConnection(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.sock")
	t.Setenv("WEZDECK_RELAY_CONTROL", path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	var opened atomic.Int32
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"requests":[]}`))
		}),
		ConnState: func(_ net.Conn, state http.ConnState) {
			if state == http.StateNew {
				opened.Add(1)
			}
		},
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	for i := 0; i < 20; i++ {
		if _, err := relayControlCall("GET", "/diag/pending?client=abcdef0123456789", nil, 10*time.Second); err != nil {
			t.Fatal(err)
		}
	}
	if n := opened.Load(); n > 2 {
		t.Fatalf("20 calls opened %d connections to the control socket", n)
	}
}
