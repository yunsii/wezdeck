package localhttp

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// POST /api/v1/web-events: allowlisted, scalar-only page traces into
// web-client.log (docs/web-observability.md). The kinds and fields match
// web/src/lib/local-events.ts; nothing else — no message text, no query.
var webEventKinds = setOf(
	"boot", "popstate", "after-back", "visibility", "link", "nav",
	"nav-collapse", "nav-frames", "session-list-return", "chat-pin",
	"chat-catch-up", "session-seen-ack", "session-focus", "session-follow",
	"host-diag", "host-reload", "composer-clear", "web-write", "session-sync",
	"session-autosync", "ticket-autosync", "session-new-picker",
	"session-controls", "chat-render", "error", "rejection", "local-route",
	"query-cache",
)

var webEventFields = setOf(
	"id", "op_id", "action", "stage", "outcome", "mode", "state",
	"status", "type", "index", "length", "count", "start", "total",
	"shown", "ms", "pinned", "skipped", "chars", "images", "busy",
	"route", "reason", "deferred", "via",
)

// session-list-return carries its measurement fields too (local-events.ts)
var webEventReturnFields = setOf(
	"source", "target", "firstFrameBefore", "firstFrameAfter", "firstCorrection",
	"maxDeviationPx", "corrections", "resizes", "startHeight", "endHeight",
	"finalTop", "durationMs", "stop",
)

func (s *Server) postWebEvents(w http.ResponseWriter, r *http.Request) {
	if !s.writeOriginAllowed(r.Header.Get("Origin")) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "origin not allowed"})
		return
	}
	if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]any{"error": "json required"})
		return
	}
	body, err := readCapped(r, webEventsMax)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "body too large"})
		return
	}
	var batch struct {
		Events  []json.RawMessage `json:"events"`
		Dropped json.Number       `json:"dropped"`
	}
	if err := json.Unmarshal(body, &batch); err != nil || batch.Events == nil || len(batch.Events) > webEventsBatch {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid events batch"})
		return
	}
	s.eventsMu.Lock()
	defer s.eventsMu.Unlock()
	accepted := 0
	for _, raw := range batch.Events {
		fields, ok := readWebEvent(raw)
		if !ok {
			continue
		}
		if err := s.webEvents.append(formatLine("info", "web_client", "event", fields)); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "web event log unavailable"})
			s.cfg.Logger.Warn("web event log unavailable", "category", "local_http", "error", err.Error())
			return
		}
		accepted++
	}
	if dropped, err := batch.Dropped.Int64(); err == nil && dropped > 0 {
		dropped = min(dropped, 1_000_000)
		line := formatLine("warn", "web_client", "browser queue overflow", map[string]string{"dropped": strconv.FormatInt(dropped, 10)})
		if err := s.webEvents.append(line); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "web event log unavailable"})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"accepted": accepted})
}

func readWebEvent(raw json.RawMessage) (map[string]string, bool) {
	var item struct {
		Kind  string                     `json:"kind"`
		Page  string                     `json:"page"`
		Seq   *json.Number               `json:"seq"`
		At    *json.Number               `json:"at"`
		Build *string                    `json:"build"`
		Data  map[string]json.RawMessage `json:"data"`
	}
	if json.Unmarshal(raw, &item) != nil || !webEventKinds[item.Kind] || !isUUID(item.Page) || item.Seq == nil {
		return nil, false
	}
	seq, err := item.Seq.Int64()
	if err != nil || seq < 1 || seq > 1<<31-1 {
		return nil, false
	}
	fields := map[string]string{"kind": item.Kind, "page": item.Page, "seq": strconv.FormatInt(seq, 10)}
	if item.At != nil {
		if at, err := item.At.Int64(); err == nil {
			fields["client_at_ms"] = strconv.FormatInt(at, 10)
		}
	}
	if item.Build != nil && len(*item.Build) <= 80 && safeToken(*item.Build, false) {
		fields["build"] = *item.Build
	}
	for name, value := range item.Data {
		if !webEventFields[name] && !(item.Kind == "session-list-return" && webEventReturnFields[name]) {
			continue
		}
		text, ok := scalar(value)
		if !ok {
			continue
		}
		limit := 80
		switch name {
		case "route":
			limit = 160
		case "reason":
			limit = 120
		}
		if len([]rune(text)) > limit {
			continue
		}
		if name == "reason" {
			// host `--reason` may be Chinese / spaces; still no control chars
			if strings.IndexFunc(text, unicode.IsControl) >= 0 {
				continue
			}
		} else if !safeToken(text, name == "route") {
			continue
		}
		fields[name] = text
	}
	if op := fields["op_id"]; op != "" {
		fields["trace_id"] = op
	} else {
		fields["trace_id"] = fields["page"]
	}
	return fields, true
}

func scalar(raw json.RawMessage) (string, bool) {
	var value any
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if decoder.Decode(&value) != nil {
		return "", false
	}
	switch v := value.(type) {
	case string:
		return v, true
	case json.Number:
		return v.String(), true
	case bool:
		return strconv.FormatBool(v), true
	}
	return "", false
}

func safeToken(s string, slash bool) bool {
	for _, c := range s {
		ok := c < 128 && (unicode.IsLetter(c) || unicode.IsDigit(c)) || c == '.' || c == '_' || c == '-' || c == ':' || (slash && c == '/')
		if !ok {
			return false
		}
	}
	return true
}

func isUUID(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i, c := range s {
		switch i {
		case 8, 13, 18, 23:
			if c != '-' {
				return false
			}
		default:
			if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F') {
				return false
			}
		}
	}
	return true
}

// formatLine writes the line shape every WezDeck log shares (StructuredLogger
// in C#, runtime-log-lib.sh): ts / level / source / category / message, then
// the fields sorted, all quoted.
func formatLine(level, category, message string, fields map[string]string) string {
	var b strings.Builder
	b.WriteString("ts=" + quote(time.Now().Format("2006-01-02 15:04:05.000")))
	b.WriteString(" level=" + quote(level))
	b.WriteString(" source=" + quote("wezdeck-local"))
	b.WriteString(" category=" + quote(category))
	b.WriteString(" message=" + quote(message))
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		b.WriteString(" " + k + "=" + quote(fields[k]))
	}
	b.WriteByte('\n')
	return b.String()
}

func quote(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`, "\r", `\r`, "\t", `\t`)
	return `"` + r.Replace(s) + `"`
}

// rotatingFile appends whole lines, rotating name → name.1 … name.N at
// maxBytes. Opened per write, so an external rotation never strands it.
type rotatingFile struct {
	mu       sync.Mutex
	path     string
	maxBytes int64
	maxFiles int
}

func (f *rotatingFile) append(line string) error {
	if f.path == "" {
		return os.ErrInvalid
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(f.path), 0o755); err != nil {
		return err
	}
	if info, err := os.Stat(f.path); err == nil && f.maxBytes > 0 && info.Size() >= f.maxBytes {
		_ = os.Remove(f.path + "." + strconv.Itoa(f.maxFiles))
		for i := f.maxFiles - 1; i >= 1; i-- {
			_ = os.Rename(f.path+"."+strconv.Itoa(i), f.path+"."+strconv.Itoa(i+1))
		}
		_ = os.Rename(f.path, f.path+".1")
	}
	file, err := os.OpenFile(f.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	_, werr := file.WriteString(line)
	cerr := file.Close()
	if werr != nil {
		return werr
	}
	return cerr
}
