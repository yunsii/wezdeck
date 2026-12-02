package main

// The relay's local control socket (~/.local/state/wezdeck/relay.sock): how
// `wezdeck-host diag` and the bridge's remote.diag.* calls reach the running
// relay (relay_diag.go), and how the relay keeps that path its own across a
// release handoff.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

func relayControlPath() string {
	if p := os.Getenv("WEZDECK_RELAY_CONTROL"); p != "" {
		return p
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local/state/wezdeck/relay.sock")
}

// serveControl: the relay's local control socket (0600, this user only).
// Returns a cleanup callback that removes the socket only if its inode still
// matches this instance and nobody answers on it (preventing a draining
// process from unlinking a newer relay's socket; inode numbers get reused).
//
// Both sides hold controlSocketLock: replace-then-listen here and
// check-then-remove in the cleanup run concurrently during a release handoff
// (the old relay drains while the new one activates, ~1 ms apart), and the old
// one's remove landed after the new one's listen — the path gone, every local
// page's diagnostics failing until the next release (2026-12-02, 2026-12-03).
// The race was never reproduced in a test, so the active relay also checks
// its path every controlWatchEvery and listens again when it is gone
// (control_restored), whoever removed it.
func (r *relay) serveControl() func() {
	path := relayControlPath()
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	ln, info, err := listenControl(path)
	if err != nil {
		r.logf("control_error", "path=%s err=%q", path, err)
		return func() {}
	}
	var ownMu sync.Mutex
	ownInfo := info
	mux := http.NewServeMux()
	// local-mode pages, through the bridge (serve.go remote.diag.*)
	mux.HandleFunc("/diag/pending", func(w http.ResponseWriter, req *http.Request) {
		client := req.URL.Query().Get("client")
		w.Header().Set("Content-Type", "application/json")
		if !uploadIDPattern.MatchString(client) {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "bad client"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"requests": localPending(client)})
	})
	// the local entry's long poll for new requests (local_diag_watch.go);
	// without `after` it answers the current count at once
	mux.HandleFunc("/diag/wait", serveDiagWait)
	mux.HandleFunc("/diag/submit", func(w http.ResponseWriter, req *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(req.Body, diagSubmitBodyMax+1))
		var head struct {
			Client string `json:"client"`
		}
		w.Header().Set("Content-Type", "application/json")
		if len(body) > diagSubmitBodyMax {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": fmt.Sprintf("diagnostics chunk over %d bytes", diagSubmitBodyMax)})
			return
		}
		if err := json.Unmarshal(body, &head); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "bad diagnostics chunk: " + err.Error()})
			return
		}
		if !uploadIDPattern.MatchString(head.Client) {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "bad client"})
			return
		}
		out, err := diagSubmit(body, "local-"+head.Client, r)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	})
	mux.HandleFunc("/diag", func(w http.ResponseWriter, req *http.Request) {
		var body struct {
			Wait   int             `json:"wait"`
			Reason string          `json:"reason"`
			Steps  json.RawMessage `json:"steps"`
		}
		_ = json.NewDecoder(io.LimitReader(req.Body, 64<<10)).Decode(&body)
		wait := 15 * time.Second
		if body.Wait > 0 {
			wait = min(time.Duration(body.Wait)*time.Second, diagWaitMax)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(r.requestDiagnostics(wait, body.Reason, body.Steps))
	})
	// idle connections close after a minute: a client that never closes its
	// own (the bridge did, 2026-12-03) cannot pile them up here
	srv := &http.Server{Handler: mux, IdleTimeout: time.Minute, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	listeners := []net.Listener{ln}
	stopWatch := make(chan struct{})
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		ticker := time.NewTicker(controlWatchEvery)
		defer ticker.Stop()
		for {
			select {
			case <-stopWatch:
				return
			case <-ticker.C:
			}
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				continue
			}
			again, info, err := listenControl(path)
			if err != nil {
				r.logf("control_error", "path=%s err=%q", path, err)
				continue
			}
			ownMu.Lock()
			ownInfo = info
			listeners = append(listeners, again)
			ownMu.Unlock()
			go func() { _ = srv.Serve(again) }()
			r.logf("control_restored", "path=%s", path)
		}
	}()
	return func() {
		close(stopWatch)
		<-watchDone
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_ = srv.Shutdown(ctx)
		cancel()
		ownMu.Lock()
		defer ownMu.Unlock()
		for _, ln := range listeners {
			_ = ln.Close() // Shutdown misses one whose Serve has not started yet
		}
		if ownInfo != nil {
			defer controlSocketLock(path)()
			if curInfo, err := os.Stat(path); err == nil && os.SameFile(ownInfo, curInfo) {
				if conn, err := net.DialTimeout("unix", path, 200*time.Millisecond); err == nil {
					_ = conn.Close() // a newer relay listens there
					return
				}
				_ = os.Remove(path)
				r.logf("control_removed", "path=%s", path)
			}
		}
	}
}

// controlWatchEvery: how soon an active relay notices its control socket's
// path is gone and listens again
var controlWatchEvery = 5 * time.Second

// listenControl: replace whatever is at path with a fresh socket (0600).
// Go unlinks a Listen-created socket path on Close whatever is there now; the
// cleanup decides instead (SetUnlinkOnClose false).
func listenControl(path string) (net.Listener, os.FileInfo, error) {
	defer controlSocketLock(path)()
	_ = os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, nil, err
	}
	if unix, ok := ln.(*net.UnixListener); ok {
		unix.SetUnlinkOnClose(false)
	}
	_ = os.Chmod(path, 0o600)
	info, _ := os.Stat(path)
	return ln, info, nil
}

// controlSocketLock: an exclusive flock on <path>.lock, held across a
// change to the control socket's path; returns the release. Without the lock
// file it proceeds unlocked rather than block the relay.
func controlSocketLock(path string) func() {
	f, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return func() {}
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		_ = f.Close()
		return func() {}
	}
	return func() {
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		_ = f.Close()
	}
}

// relayControlClient: one client for the bridge's calls, so they reuse one
// connection. A Transport per call left each keep-alive connection idle in a
// pool nobody used again — one socket per 3 s page poll, ~9000 open on each
// side after 7 h (2026-12-03).
var relayControlClient = &http.Client{
	Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", relayControlPath())
		},
		MaxIdleConns:    2,
		IdleConnTimeout: 30 * time.Second,
	},
}

// relayControlCall: the bridge asking the running relay over its control
// socket (local-mode diagnostics: serve.go remote.diag.pending / submit).
func relayControlCall(method, path string, body []byte, timeout time.Duration) (any, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	client := relayControlClient
	req, err := http.NewRequestWithContext(ctx, method, "http://relay"+path, strings.NewReader(string(body)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("relay control socket: %w (is wezdeck-relay running?)", err)
	}
	defer res.Body.Close()
	var out any
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		if m, ok := out.(map[string]any); ok {
			if msg, ok := m["error"].(string); ok {
				return nil, errors.New(msg)
			}
		}
		return nil, fmt.Errorf("relay control: %s", res.Status)
	}
	return out, nil
}
