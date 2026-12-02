package localhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Desktop is what only the GUI host's operating system knows: the input
// method, the debug browser, the browser slot. The page asks this entry by
// capability; a platform adapter answers. On Windows (WSL) the adapter is
// the Windows Runtime, reached over its loopback API — the same reads it
// serves the page directly today. Another platform plugs in its own adapter;
// a platform without one declares none of these capabilities.
type Desktop interface {
	// Platform names the adapter in /api/v1/health ("windows").
	Platform() string
	// Read fetches one desktop read by its route (desktopReads). It returns
	// the JSON body and status; an error means the adapter is unreachable.
	Read(ctx context.Context, path string) ([]byte, int, error)
	// Act runs one desktop action (desktopActions) with a body this entry has
	// already checked, on behalf of the page's (allowlisted) Origin.
	Act(ctx context.Context, route string, body []byte, origin string) ([]byte, int, error)
	// Ready reports whether the adapter answers now (health "desktop.ready").
	Ready(ctx context.Context) bool
}

// desktopReads: route → capability. Only these paths are forwarded; never a
// generic proxy.
var desktopReads = map[string]string{
	"/api/v1/rime/stats": "rime.stats",
	"/api/v1/ime":        "ime.state",
	"/api/v1/chrome":     "chrome.state",
	"/api/v1/browser":    "browser.slot",
}

// desktopActions: route → capability, the page's only Windows writes (focus
// a session's terminal, focus a WezTerm window, open VS Code).
var desktopActions = map[string]string{
	"sessions/focus":        "sessions.focus",
	"sessions/focus_window": "sessions.focus",
	"vscode/focus_or_open":  "vscode.focus_or_open",
}

const (
	desktopTimeout       = 3 * time.Second
	desktopActionTimeout = 15 * time.Second
	desktopActionMax     = 64 << 10 // RuntimeWebServer.ActionMaxBytes
	desktopReadyTTL      = 3 * time.Second
)

// desktopState caches Ready for /api/v1/health, which a page polls every 5 s
// and must never wait on the adapter: a stopped Windows Runtime does not
// refuse the connection, it hangs until the timeout — health then outlasted
// the page's own probe timeout and the page took the whole entry for down
// (2026-12-02). Health answers with the last result and refreshes it in the
// background, one check at a time.
type desktopState struct {
	mu       sync.Mutex
	ready    bool
	checked  time.Time
	checking bool
}

func (s *Server) desktopReady() bool {
	s.desktop.mu.Lock()
	defer s.desktop.mu.Unlock()
	if !s.desktop.checking && time.Since(s.desktop.checked) >= desktopReadyTTL {
		s.desktop.checking = true
		go s.refreshDesktopReady()
	}
	return s.desktop.ready
}

func (s *Server) refreshDesktopReady() {
	ctx, cancel := context.WithTimeout(context.Background(), desktopTimeout)
	defer cancel()
	ready := s.cfg.Desktop.Ready(ctx)
	s.desktop.mu.Lock()
	defer s.desktop.mu.Unlock()
	if ready != s.desktop.ready || s.desktop.checked.IsZero() {
		s.cfg.Logger.Info("desktop adapter state", "category", "local_http",
			"platform", s.cfg.Desktop.Platform(), "ready", ready)
	}
	s.desktop.ready, s.desktop.checked, s.desktop.checking = ready, time.Now(), false
}

func (s *Server) desktopAction(w http.ResponseWriter, r *http.Request, client *clientRecord, route string) {
	if _, ok := desktopActions[route]; !ok || s.cfg.Desktop == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}
	origin := r.Header.Get("Origin")
	if !s.writeOriginAllowed(origin) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "actions are not allowed from this origin"})
		return
	}
	if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]any{"error": "json body required"})
		return
	}
	body, err := readCapped(r, desktopActionMax)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "body too large"})
		return
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(body, &fields) != nil || fields == nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "body must be an object"})
		return
	}
	// never let the page choose the executable VS Code is launched with
	if route == "vscode/focus_or_open" {
		for key := range fields {
			if strings.EqualFold(key, "code_command") {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "code_command is not allowed over http"})
				return
			}
		}
	}
	client.countWrite()
	ctx, cancel := context.WithTimeout(r.Context(), desktopActionTimeout)
	defer cancel()
	started := time.Now()
	out, status, err := s.cfg.Desktop.Act(ctx, route, body, origin)
	if err != nil {
		s.cfg.Logger.Warn("desktop action failed", "category", "local_http", "route", route,
			"platform", s.cfg.Desktop.Platform(), "error", err.Error())
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": s.cfg.Desktop.Platform() + " desktop adapter unavailable",
		})
		return
	}
	s.cfg.Logger.Info("desktop action", "category", "local_http", "route", route,
		"status", status, "elapsed_ms", time.Since(started).Milliseconds())
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(out)
}

func (s *Server) desktopRead(w http.ResponseWriter, r *http.Request, path string) {
	ctx, cancel := context.WithTimeout(r.Context(), desktopTimeout)
	defer cancel()
	body, status, err := s.cfg.Desktop.Read(ctx, path)
	if err != nil {
		s.cfg.Logger.Warn("desktop adapter unavailable", "category", "local_http",
			"platform", s.cfg.Desktop.Platform(), "path", path, "error", err.Error())
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": s.cfg.Desktop.Platform() + " desktop adapter unavailable",
		})
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// WindowsRuntime is the Windows adapter: GET <BaseURL><path> on the Windows
// Runtime's loopback API (mirrored WSL networking reaches it at 127.0.0.1).
// Reads send no Origin — the Runtime serves origin-less reads to local tools.
type WindowsRuntime struct {
	BaseURL string
	Client  *http.Client
}

func (a WindowsRuntime) Platform() string { return "windows" }

func (a WindowsRuntime) Read(ctx context.Context, path string) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(a.BaseURL, "/")+path, nil)
	if err != nil {
		return nil, 0, err
	}
	return a.do(req)
}

// Act forwards the page's Origin: the Runtime checks it again for writes.
func (a WindowsRuntime) Act(ctx context.Context, route string, body []byte, origin string) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		strings.TrimRight(a.BaseURL, "/")+"/api/v1/actions/"+route, bytes.NewReader(body))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origin)
	return a.do(req)
}

func (a WindowsRuntime) Ready(ctx context.Context) bool {
	body, status, err := a.Read(ctx, "/api/v1/health")
	if err != nil || status != http.StatusOK {
		return false
	}
	var health struct {
		Ready bool `json:"ready"`
	}
	return json.Unmarshal(body, &health) == nil && health.Ready
}

func (a WindowsRuntime) do(req *http.Request) ([]byte, int, error) {
	req.Header.Set("User-Agent", "wezdeck-host-local")
	client := a.Client
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return nil, 0, err
	}
	return body, res.StatusCode, nil
}
