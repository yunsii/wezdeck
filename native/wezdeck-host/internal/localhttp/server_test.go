package localhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

const prodOrigin = "https://wezdeck.yuns.love"

type call struct {
	domain, action, payload, origin string
}

func newTestServer(t *testing.T, result func(domain, action string) (any, error)) (*Server, *[]call) {
	t.Helper()
	var calls []call
	dir := t.TempDir()
	srv, err := New(Config{
		Listen:         "127.0.0.1:35793",
		AllowedOrigins: []string{prodOrigin, "http://localhost:35790", "https://*.preview.example"},
		Version:        "test-version",
		WebEventsLog:   filepath.Join(dir, "web-client.log"),
		Dispatch: func(_ context.Context, domain, action string, payload json.RawMessage, origin, _ string) (any, error) {
			calls = append(calls, call{domain, action, string(payload), origin})
			if result != nil {
				return result(domain, action)
			}
			return map[string]any{"ok": domain + "." + action}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return srv, &calls
}

func do(srv *Server, method, target, origin, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Host = "127.0.0.1:35793"
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	return rec
}

func TestRefusesForeignHostAndOrigin(t *testing.T) {
	srv, calls := newTestServer(t, nil)
	req := httptest.NewRequest("GET", "/api/v1/health", nil)
	req.Host = "evil.example:35793" // DNS rebinding
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusMisdirectedRequest {
		t.Fatalf("rebound host: got %d", rec.Code)
	}
	if rec := do(srv, "GET", "/api/v1/remote/sessions", "https://evil.example", ""); rec.Code != http.StatusForbidden {
		t.Fatalf("foreign origin: got %d", rec.Code)
	}
	if len(*calls) != 0 {
		t.Fatalf("refused requests reached dispatch: %+v", *calls)
	}
}

func TestCORSAndPrivateNetworkPreflight(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	req := httptest.NewRequest("OPTIONS", "/api/v1/remote/send", nil)
	req.Host = "localhost:35793"
	req.Header.Set("Origin", prodOrigin)
	req.Header.Set("Access-Control-Request-Private-Network", "true")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent ||
		rec.Header().Get("Access-Control-Allow-Origin") != prodOrigin ||
		rec.Header().Get("Access-Control-Allow-Private-Network") != "true" {
		t.Fatalf("preflight: %d %v", rec.Code, rec.Header())
	}
}

func TestHealthListsCapabilities(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	rec := do(srv, "GET", "/api/v1/health", prodOrigin, "")
	var body struct {
		Ready        bool     `json:"ready"`
		Capabilities []string `json:"capabilities"`
		Version      string   `json:"version"`
		APIVersion   string   `json:"api_version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.Ready || body.APIVersion != "v1" || body.Version != "test-version" || !contains(body.Capabilities, "remote.write") {
		t.Fatalf("health: %s", rec.Body)
	}
}

func TestRemoteReadAndWriteAllowlists(t *testing.T) {
	srv, calls := newTestServer(t, nil)
	if rec := do(srv, "GET", `/api/v1/remote/session?args={"id":"x"}`, prodOrigin, ""); rec.Code != 200 {
		t.Fatalf("read: %d %s", rec.Code, rec.Body)
	}
	// a write action is never reachable through GET
	if rec := do(srv, "GET", "/api/v1/remote/send?args={}", prodOrigin, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("GET write action: %d", rec.Code)
	}
	if rec := do(srv, "POST", "/api/v1/remote/not.an.action", prodOrigin, "{}"); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown write: %d", rec.Code)
	}
	if rec := do(srv, "GET", "/api/v1/remote/session?args=[1]", prodOrigin, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("non-object args: %d", rec.Code)
	}
	if rec := do(srv, "POST", "/api/v1/remote/send", prodOrigin, `{"id":"s","text":"hi"}`); rec.Code != 200 {
		t.Fatalf("write: %d %s", rec.Code, rec.Body)
	}
	want := []call{
		{"remote", "session", `{"id":"x"}`, prodOrigin},
		{"remote", "send", `{"id":"s","text":"hi"}`, prodOrigin},
	}
	if len(*calls) != 2 || (*calls)[0] != want[0] || (*calls)[1] != want[1] {
		t.Fatalf("dispatched %+v", *calls)
	}
}

func TestWritesNeedTheProductionOrigin(t *testing.T) {
	srv, calls := newTestServer(t, nil)
	for _, origin := range []string{"", "http://localhost:35790"} {
		if rec := do(srv, "POST", "/api/v1/remote/send", origin, "{}"); rec.Code != http.StatusForbidden {
			t.Fatalf("origin %q: got %d", origin, rec.Code)
		}
		if rec := do(srv, "POST", "/api/v1/terminal-client", origin, `{"id":"wezterm"}`); rec.Code != http.StatusForbidden {
			t.Fatalf("terminal select from %q: got %d", origin, rec.Code)
		}
	}
	// a loopback dev origin may still read
	if rec := do(srv, "GET", "/api/v1/remote/sessions", "http://localhost:35790", ""); rec.Code != 200 {
		t.Fatalf("dev read: %d", rec.Code)
	}
	// wildcard origins match
	if rec := do(srv, "POST", "/api/v1/remote/send", "https://pr-1.preview.example", "{}"); rec.Code != 200 {
		t.Fatalf("wildcard write: %d", rec.Code)
	}
	if len(*calls) != 2 {
		t.Fatalf("dispatched %+v", *calls)
	}
}

func TestBridgeErrorReadsAsUnavailable(t *testing.T) {
	srv, _ := newTestServer(t, func(string, string) (any, error) { return nil, errors.New("tmux is gone") })
	rec := do(srv, "GET", "/api/v1/remote/sessions", prodOrigin, "")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"available":false`) || !strings.Contains(rec.Body.String(), "tmux is gone") {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
}

func TestCollabForwardsOnlyItsKeys(t *testing.T) {
	srv, calls := newTestServer(t, nil)
	do(srv, "GET", "/api/v1/collab/list?status=open&repo=r&evil=1", prodOrigin, "")
	if rec := do(srv, "GET", "/api/v1/collab/exec", prodOrigin, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown collab command: %d", rec.Code)
	}
	if len(*calls) != 1 || (*calls)[0].payload != `{"repo":"r","status":"open"}` {
		t.Fatalf("dispatched %+v", *calls)
	}
}

func TestTerminalClientValidatesTheID(t *testing.T) {
	srv, calls := newTestServer(t, nil)
	for _, body := range []string{`{"id":"Bad ID"}`, `{"id":"wezterm","x":1}`, `{"id":1}`} {
		if rec := do(srv, "POST", "/api/v1/terminal-client", prodOrigin, body); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: got %d", body, rec.Code)
		}
	}
	if rec := do(srv, "POST", "/api/v1/terminal-client", prodOrigin, `{"id":"windows-terminal"}`); rec.Code != 200 {
		t.Fatalf("valid select: %d %s", rec.Code, rec.Body)
	}
	if rec := do(srv, "GET", "/api/v1/terminal-client", "", ""); rec.Code != 200 {
		t.Fatalf("status: %d", rec.Code)
	}
	if len(*calls) != 2 || (*calls)[0].action != "select" || (*calls)[1].action != "status" {
		t.Fatalf("dispatched %+v", *calls)
	}
}

func TestWebEventsKeepOnlyAllowlistedScalars(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	body := `{"events":[
	  {"kind":"chat-pin","page":"2b1c6cd5-28fe-4445-a0af-5c426993411a","seq":3,"at":1796185434663,"build":"cdeadb05",
	   "data":{"pinned":true,"text":"secret message","route":"/zh/console","reason":"翻历史 到底","id":"a b"}},
	  {"kind":"keylogger","page":"2b1c6cd5-28fe-4445-a0af-5c426993411a","seq":4},
	  {"kind":"boot","page":"not-a-uuid","seq":5}
	],"dropped":2}`
	rec := do(srv, "POST", "/api/v1/web-events", prodOrigin, body)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"accepted":1`) {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	raw, err := os.ReadFile(srv.cfg.WebEventsLog)
	if err != nil {
		t.Fatal(err)
	}
	log := string(raw)
	for _, want := range []string{`category="web_client"`, `kind="chat-pin"`, `pinned="true"`, `route="/zh/console"`, `reason="翻历史 到底"`, `client_at_ms="1796185434663"`, `message="browser queue overflow"`, `dropped="2"`} {
		if !strings.Contains(log, want) {
			t.Errorf("log lacks %s:\n%s", want, log)
		}
	}
	for _, unwanted := range []string{"secret message", "keylogger", `id="a b"`} {
		if strings.Contains(log, unwanted) {
			t.Errorf("log kept %q:\n%s", unwanted, log)
		}
	}
	if rec := do(srv, "POST", "/api/v1/web-events", "", body); rec.Code != http.StatusForbidden {
		t.Fatalf("no origin: %d", rec.Code)
	}
}

func TestDiagnosticsMergeNewestFirst(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a.log")
	b := filepath.Join(dir, "b.log")
	_ = os.WriteFile(a, []byte(`ts="2026-12-02 10:00:00.000" level="info" category="sync" message="old" trace_id="t1"`+"\n"), 0o644)
	_ = os.WriteFile(b, []byte(`ts="2026-12-02 11:00:00.000" level="warn" category="web_client" message="say \"hi\""`+"\n"), 0o644)
	files := []LogFile{{"wsl:a", a}, {"windows:b", b}, {"windows:missing", filepath.Join(dir, "none")}}
	out := readDiagnostics(files, map[string][]string{})
	entries := out["entries"].([]diagnosticEntry)
	if len(entries) != 2 || entries[0].Message != `say "hi"` || entries[0].Stream != "windows:b" || entries[1].TraceID != "t1" {
		t.Fatalf("entries %+v", entries)
	}
	filtered := readDiagnostics(files, map[string][]string{"level": {"info"}})["entries"].([]diagnosticEntry)
	if len(filtered) != 1 || filtered[0].Message != "old" {
		t.Fatalf("filtered %+v", filtered)
	}
}

// While both entries serve, the read / write allowlists must match the
// Windows Runtime's, or a page would see an action work on one and 404 on
// the other depending on which entry it reached.
func TestAllowlistsMatchTheWindowsRuntime(t *testing.T) {
	src, err := os.ReadFile("../../../wezdeck-runtime/windows/src/Runtime/RuntimeWebServer.Remote.cs")
	if err != nil {
		t.Skip("Windows Runtime source not present:", err)
	}
	block := func(name string) []string {
		re := regexp.MustCompile(`(?s)` + name + ` = new\(StringComparer\.Ordinal\)\s*\{(.*?)\};`)
		m := re.FindSubmatch(src)
		if m == nil {
			t.Fatalf("%s not found", name)
		}
		var out []string
		for _, q := range regexp.MustCompile(`"([^"]+)"`).FindAllSubmatch(m[1], -1) {
			out = append(out, string(q[1]))
		}
		sort.Strings(out)
		return out
	}
	keys := func(set map[string]bool) []string {
		var out []string
		for k := range set {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}
	if got, want := keys(remoteReads), block("RemoteReadActions"); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("reads differ\n go: %v\n cs: %v", got, want)
	}
	if got, want := keys(remoteWrites), block("RemoteWriteActions"); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("writes differ\n go: %v\n cs: %v", got, want)
	}
}

// Every kind the page sends must be accepted here, or it is silently dropped.
func TestWebEventKindsCoverThePage(t *testing.T) {
	src, err := os.ReadFile("../../../../web/src/lib/local-events.ts")
	if err != nil {
		t.Skip("web source not present:", err)
	}
	m := regexp.MustCompile(`(?s)const KINDS = new Set\(\[(.*?)\]\)`).FindSubmatch(src)
	if m == nil {
		t.Fatal("KINDS not found in local-events.ts")
	}
	for _, q := range regexp.MustCompile(`'([^']+)'`).FindAllSubmatch(m[1], -1) {
		if !webEventKinds[string(q[1])] {
			t.Errorf("page kind %q is not accepted", q[1])
		}
	}
}

func contains(list []string, item string) bool {
	for _, v := range list {
		if v == item {
			return true
		}
	}
	return false
}
