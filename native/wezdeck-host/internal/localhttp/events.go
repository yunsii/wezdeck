package localhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// /events: a page holds this socket open while it is loaded, so 设备授权 ›
// 本机来源 can mark the tabs that are open now (clients "live"). The server
// sends only nudges — {"t":"diag"}: a diagnostics request waits, ask now
// (host-diag.ts); {"t":"session"}: a session a page reads changed, read it
// now (session_watch.go) — never data; each query keeps its own refetch interval
// (console-data.tsx). A ping every 30 s drops a peer that vanished.
const eventsPing = 30 * time.Second

// nudges: Nudge closes the current channel and leaves a fresh one, so every
// open socket wakes once per call; each socket then sends every kind nudged
// since it last sent (a "session" nudge right after a "diag" one must not
// swallow it — kinds are few, so a map of kind → generation is enough).
type nudges struct {
	mu    sync.Mutex
	gen   uint64
	kinds map[string]uint64
	wake  chan struct{}
}

func (n *nudges) wait() <-chan struct{} {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.wake == nil {
		n.wake = make(chan struct{})
	}
	return n.wake
}

// since: the kinds nudged after generation `seen`, and the generation now.
func (n *nudges) since(seen uint64) ([]string, uint64) {
	n.mu.Lock()
	defer n.mu.Unlock()
	var out []string
	for kind, gen := range n.kinds {
		if gen > seen {
			out = append(out, kind)
		}
	}
	return out, n.gen
}

// Nudge tells every page open now to act on `kind` (one word, see above).
func (s *Server) Nudge(kind string) {
	n := &s.nudges
	n.mu.Lock()
	defer n.mu.Unlock()
	n.gen++
	if n.kinds == nil {
		n.kinds = map[string]uint64{}
	}
	n.kinds[kind] = n.gen
	if n.wake != nil {
		close(n.wake)
	}
	n.wake = make(chan struct{})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request, client *clientRecord) {
	// the server's request deadlines would cut a long-lived socket
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})
	// ServeHTTP already checked Origin against the allowlist
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	client.addLive(1)
	defer client.addLive(-1)
	ctx := conn.CloseRead(r.Context())
	ticker := time.NewTicker(eventsPing)
	defer ticker.Stop()
	nudged := s.nudges.wait()
	_, seen := s.nudges.since(0)
	for {
		select {
		case <-nudged:
			nudged = s.nudges.wait()
			var kinds []string
			kinds, seen = s.nudges.since(seen)
			for _, kind := range kinds {
				frame, _ := json.Marshal(map[string]string{"t": kind})
				write, cancel := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Write(write, websocket.MessageText, frame)
				cancel()
				if err != nil {
					conn.Close(websocket.StatusGoingAway, "write failed")
					return
				}
			}
		case <-ctx.Done():
			conn.Close(websocket.StatusNormalClosure, "")
			return
		case <-ticker.C:
			ping, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Ping(ping)
			cancel()
			if err != nil {
				conn.Close(websocket.StatusGoingAway, "ping timeout")
				return
			}
		}
	}
}
