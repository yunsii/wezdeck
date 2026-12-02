package localhttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type fakeDesktop struct {
	paths   []string
	down    bool
	acts    []string
	origins []string
	mu      sync.Mutex
	readies int
	hang    time.Duration
}

func (f *fakeDesktop) Act(_ context.Context, route string, body []byte, origin string) ([]byte, int, error) {
	if f.down {
		return nil, 0, errors.New("connection refused")
	}
	f.acts = append(f.acts, route+" "+string(body))
	f.origins = append(f.origins, origin)
	return []byte(`{"ok":true}`), http.StatusOK, nil
}

func (f *fakeDesktop) Ready(context.Context) bool {
	time.Sleep(f.hang)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.readies++
	return !f.down
}

func (f *fakeDesktop) readyCalls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.readies
}

// waitDesktopReady polls health until the background check has landed.
func waitDesktopReady(t *testing.T, srv *Server, want bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, d := healthCaps(t, srv); d != nil && d.Ready == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("desktop.ready never became %v", want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (f *fakeDesktop) Platform() string { return "windows" }

func (f *fakeDesktop) Read(_ context.Context, path string) ([]byte, int, error) {
	f.paths = append(f.paths, path)
	if f.down {
		return nil, 0, errors.New("connection refused")
	}
	return []byte(`{"from":"` + path + `"}`), http.StatusOK, nil
}

type desktopHealth struct {
	Platform string `json:"platform"`
	Ready    bool   `json:"ready"`
}

func healthCaps(t *testing.T, srv *Server) (caps []string, desktop *desktopHealth) {
	t.Helper()
	var body struct {
		Capabilities []string       `json:"capabilities"`
		Desktop      *desktopHealth `json:"desktop"`
	}
	if err := json.Unmarshal(do(srv, http.MethodGet, "/api/v1/health", prodOrigin, "").Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.Capabilities, body.Desktop
}

func TestDesktopReadsNeedAnAdapter(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	caps, desktop := healthCaps(t, srv)
	if contains(caps, "rime.stats") || contains(caps, "sessions.focus") || desktop != nil {
		t.Fatalf("no adapter must declare no desktop capability: %v %v", caps, desktop)
	}
	if rec := do(srv, http.MethodPost, "/api/v1/actions/sessions/focus", prodOrigin, "{}"); rec.Code != http.StatusNotFound {
		t.Fatalf("action without adapter = %d", rec.Code)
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
	for _, want := range []string{"rime.stats", "ime.state", "chrome.state", "browser.slot", "events", "sessions.focus", "vscode.focus_or_open"} {
		if !contains(caps, want) {
			t.Fatalf("capabilities %v lack %s", caps, want)
		}
	}
	if desktop == nil || desktop.Platform != "windows" {
		t.Fatalf("desktop = %+v", desktop)
	}
	waitDesktopReady(t, srv, true)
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

func TestDesktopActionsKeepTheWriteGuards(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	fake := &fakeDesktop{}
	srv.cfg.Desktop = fake
	ok := do(srv, http.MethodPost, "/api/v1/actions/Sessions/focus", prodOrigin, `{"session_id":"s1"}`)
	if ok.Code != http.StatusOK || len(fake.acts) != 1 || fake.acts[0] != `sessions/focus {"session_id":"s1"}` || fake.origins[0] != prodOrigin {
		t.Fatalf("focus = %d %v %v", ok.Code, fake.acts, fake.origins)
	}
	refused := []struct {
		name, path, origin, body string
		code                     int
	}{
		{"not allowlisted", "/api/v1/actions/clipboard/write", prodOrigin, "{}", http.StatusNotFound},
		{"loopback dev origin", "/api/v1/actions/sessions/focus", "http://localhost:35790", "{}", http.StatusForbidden},
		{"no origin", "/api/v1/actions/sessions/focus", "", "{}", http.StatusForbidden},
		{"not an object", "/api/v1/actions/sessions/focus_window", prodOrigin, "[1]", http.StatusBadRequest},
		{"code_command", "/api/v1/actions/vscode/focus_or_open", prodOrigin, `{"path":"/x","Code_Command":"calc"}`, http.StatusBadRequest},
		{"too large", "/api/v1/actions/sessions/focus", prodOrigin, `{"x":"` + strings.Repeat("a", desktopActionMax) + `"}`, http.StatusRequestEntityTooLarge},
	}
	for _, c := range refused {
		if rec := do(srv, http.MethodPost, c.path, c.origin, c.body); rec.Code != c.code {
			t.Errorf("%s = %d, want %d", c.name, rec.Code, c.code)
		}
	}
	if len(fake.acts) != 1 {
		t.Fatalf("refused actions reached the adapter: %v", fake.acts)
	}
	fake.down = true
	if rec := do(srv, http.MethodPost, "/api/v1/actions/vscode/focus_or_open", prodOrigin, `{"path":"/x"}`); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("down adapter = %d", rec.Code)
	}
}

func TestDesktopReadyIsCached(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	fake := &fakeDesktop{}
	srv.cfg.Desktop = fake
	waitDesktopReady(t, srv, true)
	for i := 0; i < 5; i++ {
		healthCaps(t, srv)
	}
	if n := fake.readyCalls(); n != 1 {
		t.Fatalf("Ready probed %d times within its TTL", n)
	}
}

// A stopped Windows Runtime hangs instead of refusing: health must not wait
// for it, or the page's probe times out and takes the whole entry for down.
func TestHealthNeverWaitsOnAHangingAdapter(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	srv.cfg.Desktop = &fakeDesktop{down: true, hang: 2 * time.Second}
	for i := 0; i < 3; i++ {
		started := time.Now()
		_, desktop := healthCaps(t, srv)
		if elapsed := time.Since(started); elapsed > 200*time.Millisecond {
			t.Fatalf("health took %v behind a hanging adapter", elapsed)
		}
		if desktop == nil || desktop.Ready {
			t.Fatalf("desktop = %+v, want not ready", desktop)
		}
	}
}

func TestWindowsRuntimeActionForwardsTheOrigin(t *testing.T) {
	var got *http.Request
	var body string
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		if r.URL.Path == "/api/v1/health" {
			_, _ = w.Write([]byte(`{"ready":true}`))
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer runtime.Close()
	adapter := WindowsRuntime{BaseURL: runtime.URL}
	if _, status, err := adapter.Act(context.Background(), "vscode/focus_or_open", []byte(`{"path":"/x"}`), prodOrigin); err != nil || status != http.StatusOK {
		t.Fatalf("act = %d %v", status, err)
	}
	if got.Method != http.MethodPost || got.URL.Path != "/api/v1/actions/vscode/focus_or_open" ||
		got.Header.Get("Origin") != prodOrigin || got.Header.Get("Content-Type") != "application/json" || body != `{"path":"/x"}` {
		t.Fatalf("forwarded %s %s origin=%q body=%s", got.Method, got.URL.Path, got.Header.Get("Origin"), body)
	}
	if !adapter.Ready(context.Background()) {
		t.Fatal("ready Runtime reads as down")
	}
	runtime.Close()
	if adapter.Ready(context.Background()) {
		t.Fatal("stopped Runtime reads as ready")
	}
}
