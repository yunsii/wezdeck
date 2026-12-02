package localhttp

import (
	"context"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

// /events: a page holds this socket open while it is loaded, so 设备授权 ›
// 本机来源 can mark the tabs that are open now (clients "live"). Presence
// only — nothing is sent; each query keeps its own refetch interval
// (console-data.tsx). A ping every 30 s drops a peer that vanished.
const eventsPing = 30 * time.Second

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
	for {
		select {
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
