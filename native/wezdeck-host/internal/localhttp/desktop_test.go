package localhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type fakeDesktop struct {
	paths []string
	down  bool
}

func (f *fakeDesktop) Platform() string { return "windows" }

func (f *fakeDesktop) Read(_ context.Context, path string) ([]byte, int, error) {
	f.paths = append(f.paths, path)
	if f.down {
		return nil, 0, errors.New("connection refused")
	}
	return []byte(`{"from":"` + path + `"}`), http.StatusOK, nil
}

func healthCaps(t *testing.T, srv *Server) (caps []string, desktop string) {
	t.Helper()
	var body struct {
		Capabilities []string `json:"capabilities"`
		Desktop      string   `json:"desktop"`
	}
	if err := json.Unmarshal(do(srv, http.MethodGet, "/api/v1/health", prodOrigin, "").Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.Capabilities, body.Desktop
}

func TestDesktopReadsNeedAnAdapter(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	caps, desktop := healthCaps(t, srv)
	if contains(caps, "rime.stats") || desktop != "" {
		t.Fatalf("no adapter must declare no desktop reads: %v %q", caps, desktop)
	}
	if rec := do(srv, http.MethodGet, "/api/v1/ime", prodOrigin, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("ime without adapter = %d", rec.Code)
	}
}

func TestDesktopReadsForwardOnlyTheirRoutes(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	fake := &fakeDesktop{}
	srv.cfg.Desktop = fake
	caps, desktop := healthCaps(t, srv)
	for _, want := range []string{"rime.stats", "ime.state", "chrome.state", "browser.slot", "events"} {
		if !contains(caps, want) {
			t.Fatalf("capabilities %v lack %s", caps, want)
		}
	}
	if desktop != "windows" {
		t.Fatalf("desktop = %q", desktop)
	}
	for path := range desktopReads {
		rec := do(srv, http.MethodGet, path+"?x=1", prodOrigin, "")
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"from":"`+path+`"`) {
			t.Fatalf("%s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	// the Runtime's other routes stay its own: never a generic proxy
	for _, path := range []string{"/api/v1/wakatime", "/api/v1/actions/sessions/focus", "/api/v1/rime"} {
		do(srv, http.MethodGet, path, prodOrigin, "")
	}
	if len(fake.paths) != len(desktopReads) {
		t.Fatalf("forwarded %v", fake.paths)
	}
}

func TestDesktopAdapterDownIs503(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	srv.cfg.Desktop = &fakeDesktop{down: true}
	rec := do(srv, http.MethodGet, "/api/v1/chrome", prodOrigin, "")
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "windows desktop adapter unavailable") {
		t.Fatalf("down adapter = %d %s", rec.Code, rec.Body.String())
	}
}

func TestWindowsRuntimeAdapterSendsNoOrigin(t *testing.T) {
	var got *http.Request
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		w.WriteHeader(http.StatusTeapot)
		_, _ = w.Write([]byte(`{"mode":"zh"}`))
	}))
	defer runtime.Close()
	body, status, err := WindowsRuntime{BaseURL: runtime.URL + "/"}.Read(context.Background(), "/api/v1/ime")
	if err != nil || status != http.StatusTeapot || string(body) != `{"mode":"zh"}` {
		t.Fatalf("read = %s %d %v", body, status, err)
	}
	if got.URL.Path != "/api/v1/ime" || got.Header.Get("Origin") != "" || got.UserAgent() != "wezdeck-host-local" {
		t.Fatalf("request = %s origin=%q ua=%q", got.URL.Path, got.Header.Get("Origin"), got.UserAgent())
	}
	runtime.Close()
	if _, _, err := (WindowsRuntime{BaseURL: runtime.URL}).Read(context.Background(), "/api/v1/ime"); err == nil {
		t.Fatal("a stopped Runtime must read as an error")
	}
}

func liveCount(t *testing.T, srv *Server) int64 {
	t.Helper()
	var body struct {
		Clients []struct {
			Origin string `json:"origin"`
			Live   int64  `json:"live"`
		} `json:"clients"`
	}
	_ = json.Unmarshal(do(srv, http.MethodGet, "/api/v1/clients", "", "").Body.Bytes(), &body)
	var live int64
	for _, c := range body.Clients {
		if c.Origin == prodOrigin {
			live += c.Live
		}
	}
	return live
}

func TestEventsSocketCountsOpenPages(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:35793"
		srv.ServeHTTP(w, r)
	}))
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/events",
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": {prodOrigin}}})
	if err != nil {
		t.Fatal(err)
	}
	waitLive(t, srv, 1)
	conn.Close(websocket.StatusNormalClosure, "")
	waitLive(t, srv, 0)

	// a foreign origin never gets the socket
	_, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/events",
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://evil.example"}}})
	if err == nil || res == nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("foreign origin: err=%v res=%v", err, res)
	}
}

func waitLive(t *testing.T, srv *Server, want int64) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for liveCount(t, srv) != want {
		if time.Now().After(deadline) {
			t.Fatalf("live = %d, want %d", liveCount(t, srv), want)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
