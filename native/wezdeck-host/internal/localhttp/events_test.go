package localhttp

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Nudge reaches every open /events socket as {"t":kind}
func TestEventsCarryNudges(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv, err := New(Config{
		Listen:         ln.Addr().String(),
		AllowedOrigins: []string{prodOrigin},
		Dispatch: func(context.Context, string, string, json.RawMessage, string, string) (any, error) {
			return nil, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	hs := httptest.NewUnstartedServer(srv)
	hs.Listener = ln
	hs.Start()
	defer hs.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	header := http.Header{"Origin": {prodOrigin}}
	var conns []*websocket.Conn
	for i := 0; i < 2; i++ {
		conn, _, err := websocket.Dial(ctx, "ws://"+ln.Addr().String()+"/events", &websocket.DialOptions{HTTPHeader: header})
		if err != nil {
			t.Fatal(err)
		}
		defer conn.CloseNow()
		conns = append(conns, conn)
	}
	// a socket waits for nudges a moment after the upgrade: keep nudging
	// until each has one
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			srv.Nudge("diag")
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
			}
		}
	}()
	for i, conn := range conns {
		_, frame, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("socket %d: %v", i, err)
		}
		if string(frame) != `{"t":"diag"}` {
			t.Fatalf("socket %d: %s", i, frame)
		}
	}
}
