// Package localhttp is the loopback HTTP entry for a browser on the host
// (`wezdeck-host local`, docs/architecture.md "Posix Host"). It answers the
// same routes the Windows Runtime used to forward to WSL — session reads and
// writes, ticket reads, web events, diagnostics — by calling the
// bridge dispatcher in-process, so a page on the host no longer depends on
// the Windows Runtime for anything but Windows-only actions.
//
// Trust model, unchanged from RuntimeWebServer.cs: loopback Host names only
// (DNS rebinding), an allowlisted Origin for every cross-origin call, and
// writes only from an allowlisted origin that is not itself on loopback.
package localhttp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// Dispatch runs one bridge action (serve.go dispatch). A non-nil error is the
// bridge's own error text, returned to the page as {available:false,error}.
type Dispatch func(ctx context.Context, domain, action string, payload json.RawMessage, origin, agent string) (any, error)

// LogFile is one log the diagnostics view reads (`stream` names it).
type LogFile struct {
	Name string
	Path string
}

type Config struct {
	Listen         string
	AllowedOrigins []string
	Dispatch       Dispatch
	Version        string
	// WebEventsLog is where POST /api/v1/web-events lands (rotated at 1 MiB).
	WebEventsLog string
	// DiagnosticLogs is what GET /api/v1/diagnostics merges, newest first.
	DiagnosticLogs func() []LogFile
	// Desktop answers the OS-only reads (desktop.go); nil on a host without
	// a platform adapter, which then declares none of them.
	Desktop Desktop
	Logger  *slog.Logger
}

// Capabilities this entry always serves; the page sends each one here when
// listed, else over the remote link (web/src/lib/local-routes.ts).
var Capabilities = []string{
	"remote.read", "remote.write", "collab.read", "wsl.status",
	"web.events", "clients.read", "diagnostics.logs", "terminal.select",
	"events",
}

// capabilities adds the desktop reads when a platform adapter is wired.
func (s *Server) capabilities() []string {
	caps := append([]string(nil), Capabilities...)
	if s.cfg.Desktop != nil {
		for _, path := range []string{"/api/v1/rime/stats", "/api/v1/ime", "/api/v1/chrome", "/api/v1/browser"} {
			caps = append(caps, desktopReads[path])
		}
		caps = append(caps, "sessions.focus", "vscode.focus_or_open")
	}
	return caps
}

type Server struct {
	cfg       Config
	port      string
	startedAt time.Time
	clients   *clientTable
	webEvents *rotatingFile
	eventsMu  sync.Mutex
	desktop   desktopState
	nudges    nudges
}

func New(cfg Config) (*Server, error) {
	_, port, err := net.SplitHostPort(cfg.Listen)
	if err != nil {
		return nil, fmt.Errorf("listen address %q: %w", cfg.Listen, err)
	}
	if cfg.Dispatch == nil {
		return nil, errors.New("dispatch is required")
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if cfg.DiagnosticLogs == nil {
		cfg.DiagnosticLogs = func() []LogFile { return nil }
	}
	return &Server{
		cfg:       cfg,
		port:      port,
		startedAt: time.Now(),
		clients:   newClientTable(),
		webEvents: &rotatingFile{path: cfg.WebEventsLog, maxBytes: 1 << 20, maxFiles: 3},
	}, nil
}

// ListenAndServe serves until ctx ends, then drains for up to 5 s.
func (s *Server) ListenAndServe(ctx context.Context) error {
	srv := &http.Server{
		Addr:              s.cfg.Listen,
		Handler:           s,
		ReadHeaderTimeout: 5 * time.Second,
		// writes wait for the slowest bridge action (the ticket CLI, 60 s)
		WriteTimeout: 90 * time.Second,
		IdleTimeout:  60 * time.Second,
	}
	ln, err := net.Listen("tcp", s.cfg.Listen)
	if err != nil {
		return err
	}
	s.cfg.Logger.Info("local http listening", "category", "local_http", "listen", s.cfg.Listen, "version", s.cfg.Version)
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(shutdown)
	}
}

const (
	slowRequest         = 500 * time.Millisecond
	remoteArgsMax       = 4096
	remoteWriteMax      = 256 << 10 // an upload chunk is ≤ 64 KB decoded
	webEventsMax        = 64 << 10
	webEventsBatch      = 20
	terminalBodyMax     = 1024
	remotePrefix        = "/api/v1/remote/"
	collabPrefix        = "/api/v1/collab/"
	desktopActionPrefix = "/api/v1/actions/"
	readTimeout         = 9 * time.Second
	writeTimeoutLong    = 85 * time.Second
)

// The page's sessions / tickets surface on this host (web/tests/architecture.unit.test.ts
// checks the architecture page lists every action).
var remoteReads = setOf(
	"sessions", "session", "windows", "upload.get", "sent.list", "write.status", "repos", "repo.links", "repo.icon", "agent.profiles", "workstations", "ticket.targets",
	"session.new.job", "session.handoff.job", "session.autotitle.status", "session.image", "session.file", "session.history", "session.search", "session.search.detail", "session.open.job", "session.search.ask.job", "session.git", "session.git.diff", "session.git.commit",
	"session.skills", "contact.suggest", "habit.weekly", "input.metrics", "habit.schedule.status", "schedule.list", "collab.run.chat", "collab.diff", "collab.manager.chat", "devices", "host.warp.status", "host.oppo.status", "host.resources", "host.disk.candidates", "disk.reclaim.status",
	"diag.pending",
)

var remoteWrites = setOf(
	"send", "input.metrics.record", "window.manage", "deferred.enqueue", "deferred.policy", "deferred.release", "deferred.cancel", "key", "reply", "attach", "upload", "sent.action", "clear", "session.new", "session.new.trust", "session.spawn", "agent.profile.configure", "agent.profile.model", "agent.profile.settings", "repo.agent.set", "repo.look.set", "repo.retire", "session.restart", "session.switch", "session.open", "session.search.ask", "session.order", "session.tags.update", "session.follow_up.update", "session.inbox", "session.tag_color.update", "session.tag.manage", "session.delete",
	"session.handoff", "session.autotitle.update", "habit.refresh", "habit.schedule.update", "schedule.control", "ticket.draft", "ticket.new", "ticket.close", "ticket.manager.start", "ticket.manager.park", "ticket.manager.send", "worktree.describe", "worktree.recycle", "worktree.remove", "host.warp.set", "disk.reclaim.start",
	"device.approve", "device.revoke",
	"diag.submit",
)

// mirrors collab.Flags (internal/collab) — never a generic bridge proxy
var collabQueryKeys = map[string][]string{
	"health":     {"repo"},
	"list":       {"status", "repo", "parent", "since", "limit"},
	"show":       {"id"},
	"events":     {"after", "ticket", "limit"},
	"run":        {"run"},
	"prompt":     {"sha"},
	"transcript": {"run", "tail"},
	"metrics":    {"window", "ticket", "parent", "repo"},
	"graph":      {"id"},
}

func setOf(items ...string) map[string]bool {
	out := make(map[string]bool, len(items))
	for _, item := range items {
		out[item] = true
	}
	return out
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// DNS rebinding: a page rebound to 127.0.0.1 sends its own Host name
	if !s.loopbackHost(r.Host) {
		w.WriteHeader(http.StatusMisdirectedRequest)
		return
	}
	origin := r.Header.Get("Origin")
	if origin != "" {
		if !s.originAllowed(origin) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", origin)
		h.Set("Vary", "Origin")
		h.Set("Access-Control-Allow-Headers", "content-type, authorization")
		h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		// the public HTTPS console → loopback needs Chrome's Private
		// Network Access grant, or the browser blocks the request
		if strings.EqualFold(r.Header.Get("Access-Control-Request-Private-Network"), "true") {
			h.Set("Access-Control-Allow-Private-Network", "true")
		}
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	client := s.clients.track(origin, r.UserAgent())
	rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
	started := time.Now()
	s.route(rec, r, client)
	if elapsed := time.Since(started); elapsed >= slowRequest || rec.status >= 500 {
		s.cfg.Logger.Warn("slow http request", "category", "local_http", "method", r.Method,
			"path", r.URL.Path, "status", rec.status, "elapsed_ms", elapsed.Milliseconds())
	}
}

func (s *Server) route(w http.ResponseWriter, r *http.Request, client *clientRecord) {
	path := r.URL.Path
	switch {
	case path == "/api/v1/terminal-client":
		s.terminalClient(w, r, client)
		return
	case strings.HasPrefix(path, remotePrefix) && r.Method == http.MethodPost:
		s.remoteWrite(w, r, client, strings.ToLower(strings.TrimPrefix(path, remotePrefix)))
		return
	case path == "/api/v1/web-events" && r.Method == http.MethodPost:
		s.postWebEvents(w, r)
		return
	case path == "/events" && r.Method == http.MethodGet:
		s.events(w, r, client)
		return
	case strings.HasPrefix(path, desktopActionPrefix) && r.Method == http.MethodPost:
		s.desktopAction(w, r, client, strings.ToLower(strings.TrimPrefix(path, desktopActionPrefix)))
		return
	}
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	switch {
	case strings.HasPrefix(path, remotePrefix):
		s.remoteRead(w, r, strings.ToLower(strings.TrimPrefix(path, remotePrefix)))
	case strings.HasPrefix(path, collabPrefix):
		s.collab(w, r, strings.ToLower(strings.TrimPrefix(path, collabPrefix)))
	case path == "/api/v1/health":
		health := map[string]any{
			"api_version":  "v1",
			"instance_id":  fmt.Sprintf("wezdeck-local-%d", os.Getpid()),
			"ready":        true,
			"uptime_ms":    time.Since(s.startedAt).Milliseconds(),
			"capabilities": s.capabilities(),
			"observed_at":  time.Now().UTC().Format(time.RFC3339Nano),
			"version":      s.cfg.Version,
		}
		if s.cfg.Desktop != nil {
			health["desktop"] = map[string]any{
				"platform": s.cfg.Desktop.Platform(),
				"ready":    s.desktopReady(),
			}
		}
		writeJSON(w, http.StatusOK, health)
	case path == "/api/v1/wsl":
		s.bridge(w, r, "bridge", "status", nil, readTimeout)
	case path == "/api/v1/diagnostics":
		writeJSON(w, http.StatusOK, readDiagnostics(s.cfg.DiagnosticLogs(), r.URL.Query()))
	case path == "/api/v1/clients":
		writeJSON(w, http.StatusOK, s.clients.snapshot(s.startedAt))
	case desktopReads[path] != "" && s.cfg.Desktop != nil:
		s.desktopRead(w, r, path)
	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
	}
}

// bridge answers like RuntimeWebServer.ReadBridge: the action's result, or
// HTTP 200 {available:false,error} when the bridge refused it.
func (s *Server) bridge(w http.ResponseWriter, r *http.Request, domain, action string, payload json.RawMessage, timeout time.Duration) {
	result, err := s.call(r, domain, action, payload, timeout)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"available": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) call(r *http.Request, domain, action string, payload json.RawMessage, timeout time.Duration) (any, error) {
	if len(payload) == 0 {
		payload = json.RawMessage("{}")
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	agent := r.UserAgent()
	if len(agent) > clientUAMax {
		agent = agent[:clientUAMax]
	}
	result, err := s.cfg.Dispatch(ctx, domain, action, payload, r.Header.Get("Origin"), agent)
	if err != nil {
		return nil, err
	}
	if result == nil {
		return map[string]any{}, nil
	}
	return result, nil
}

func (s *Server) remoteRead(w http.ResponseWriter, r *http.Request, action string) {
	if !remoteReads[action] {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}
	raw := r.URL.Query().Get("args")
	if raw == "" {
		raw = "{}"
	}
	if len(raw) > remoteArgsMax {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "args too long"})
		return
	}
	if err := requireObject([]byte(raw)); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	s.bridge(w, r, "remote", action, json.RawMessage(raw), readTimeout)
}

func (s *Server) remoteWrite(w http.ResponseWriter, r *http.Request, client *clientRecord, action string) {
	if !remoteWrites[action] {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}
	// the production console only: no Origin (curl, a script) or a loopback
	// dev origin cannot type into an agent
	if !s.writeOriginAllowed(r.Header.Get("Origin")) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "writes are not allowed from this origin"})
		return
	}
	if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]any{"error": "json body required"})
		return
	}
	body, err := readCapped(r, remoteWriteMax)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "body too large"})
		return
	}
	if len(body) == 0 {
		body = []byte("{}")
	}
	if err := requireObject(body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "body must be an object"})
		return
	}
	client.countWrite()
	s.bridge(w, r, "remote", action, body, writeTimeoutLong)
}

func (s *Server) collab(w http.ResponseWriter, r *http.Request, command string) {
	keys, ok := collabQueryKeys[command]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}
	payload := map[string]string{}
	query := r.URL.Query()
	for _, key := range keys {
		if value := query.Get(key); value != "" {
			payload[key] = value
		}
	}
	body, _ := json.Marshal(payload)
	s.bridge(w, r, "collab", command, body, readTimeout)
}

func (s *Server) terminalClient(w http.ResponseWriter, r *http.Request, client *clientRecord) {
	selecting := r.Method == http.MethodPost
	if !selecting && r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	payload := json.RawMessage("{}")
	if selecting {
		if !s.writeOriginAllowed(r.Header.Get("Origin")) {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "terminal selection is allowed only from the host console"})
			return
		}
		if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
			w.WriteHeader(http.StatusUnsupportedMediaType)
			return
		}
		body, err := readCapped(r, terminalBodyMax)
		if err != nil {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			return
		}
		var req map[string]json.RawMessage
		var id string
		if json.Unmarshal(body, &req) != nil || len(req) != 1 || json.Unmarshal(req["id"], &id) != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "expected only an id string"})
			return
		}
		if !terminalPluginID(id) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid terminal plugin id"})
			return
		}
		payload, _ = json.Marshal(map[string]string{"id": id})
	}
	action := "status"
	if selecting {
		action = "select"
	}
	result, err := s.call(r, "terminal", action, payload, 6*time.Second)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
		s.cfg.Logger.Warn("terminal selection failed", "category", "local_http", "action", action, "error", err.Error())
		return
	}
	if selecting {
		client.countWrite()
		s.cfg.Logger.Info("terminal selection saved", "category", "local_http", "client", string(payload))
	}
	writeJSON(w, http.StatusOK, result)
}

func terminalPluginID(id string) bool {
	if id == "" || len(id) > 48 || !(id[0] >= 'a' && id[0] <= 'z' || id[0] >= '0' && id[0] <= '9') {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			return false
		}
	}
	return true
}

func (s *Server) loopbackHost(host string) bool {
	name, port, err := net.SplitHostPort(host)
	if err != nil || port != s.port {
		return false
	}
	return name == "127.0.0.1" || name == "::1" || strings.EqualFold(name, "localhost")
}

func (s *Server) originAllowed(origin string) bool {
	for _, allowed := range s.cfg.AllowedOrigins {
		if strings.EqualFold(allowed, origin) {
			return true
		}
		if i := strings.IndexByte(allowed, '*'); i >= 0 &&
			len(origin) >= len(allowed)-1 &&
			strings.HasPrefix(strings.ToLower(origin), strings.ToLower(allowed[:i])) &&
			strings.HasSuffix(strings.ToLower(origin), strings.ToLower(allowed[i+1:])) {
			return true
		}
	}
	return false
}

// writes into agent panes: an allowlisted origin that is not this computer's
// own http://localhost / 127.0.0.1 — any dev server there (another project, a
// bad dependency, an XSS) could otherwise type into an agent
func (s *Server) writeOriginAllowed(origin string) bool {
	if origin == "" || !s.originAllowed(origin) {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" {
		return false
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") {
		return false
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return false
	}
	return true
}

func requireObject(body []byte) error {
	var value any
	if err := json.Unmarshal(body, &value); err != nil {
		return err
	}
	if _, ok := value.(map[string]any); !ok {
		return errors.New("args must be an object")
	}
	return nil
}

func readCapped(r *http.Request, max int64) ([]byte, error) {
	if r.ContentLength > max {
		return nil, errors.New("body too large")
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > max {
		return nil, errors.New("body too large")
	}
	return body, nil
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

// Unwrap lets http.ResponseController reach the connection (events.go).
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// Hijack: the /events WebSocket upgrade takes over the connection.
func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hj, ok := r.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("connection cannot be hijacked")
	}
	r.status = http.StatusSwitchingProtocols
	return hj.Hijack()
}
