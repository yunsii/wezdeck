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
// (host-diag.ts) — never data; each query keeps its own refetch interval
// (console-data.tsx). A ping every 30 s drops a peer that vanished.
const eventsPing = 30 * time.Second

// nudges: Nudge closes the current channel and leaves a fresh one, so every
// open socket wakes once per call and sends the latest kind.
type nudges struct {
	mu   sync.Mutex
	kind string
	wake chan struct{}
}

func (n *nudges) wait() <-chan struct{} {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.wake == nil {
		n.wake = make(chan struct{})
	}
	return n.wake
}

func (n *nudges) last() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.kind
}

// Nudge tells every page open now to act on `kind` (one word, see above).
func (s *Server) Nudge(kind string) {
	n := &s.nudges
	n.mu.Lock()
	defer n.mu.Unlock()
	n.kind = kind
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
	for {
		select {
		case <-nudged:
			nudged = s.nudges.wait()
			frame, _ := json.Marshal(map[string]string{"t": s.nudges.last()})
			write, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Write(write, websocket.MessageText, frame)
			cancel()
			if err != nil {
				conn.Close(websocket.StatusGoingAway, "write failed")
				return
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
