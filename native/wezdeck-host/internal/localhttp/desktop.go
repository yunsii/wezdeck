package localhttp

import (
	"context"
	"io"
	"net/http"
	"strings"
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
}

// desktopReads: route → capability. Only these paths are forwarded; never a
// generic proxy.
var desktopReads = map[string]string{
	"/api/v1/rime/stats": "rime.stats",
	"/api/v1/ime":        "ime.state",
	"/api/v1/chrome":     "chrome.state",
	"/api/v1/browser":    "browser.slot",
}

const desktopTimeout = 3 * time.Second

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
// No Origin is sent — the Runtime serves origin-less reads to local tools.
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
