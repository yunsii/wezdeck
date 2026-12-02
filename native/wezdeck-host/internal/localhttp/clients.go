package localhttp

import (
	"sort"
	"sync"
	"time"
)

// Who uses this entry from the host (设备授权 › 本机来源): one row per
// Origin + User-Agent, in memory since the process started
// (RuntimeWebServer.Clients.cs did the same for the Windows entry).
const (
	clientsMax  = 50
	clientUAMax = 300
)

type clientRecord struct {
	mu        sync.Mutex
	origin    string
	userAgent string
	firstSeen time.Time
	lastSeen  time.Time
	requests  int64
	writes    int64
	live      int64 // open /events sockets (events.go)
}

func (c *clientRecord) addLive(delta int64) {
	c.mu.Lock()
	c.live += delta
	c.mu.Unlock()
}

func (c *clientRecord) countWrite() {
	c.mu.Lock()
	c.writes++
	c.mu.Unlock()
}

type clientTable struct {
	mu   sync.Mutex
	rows map[string]*clientRecord
}

func newClientTable() *clientTable {
	return &clientTable{rows: map[string]*clientRecord{}}
}

func (t *clientTable) track(origin, ua string) *clientRecord {
	if len(ua) > clientUAMax {
		ua = ua[:clientUAMax]
	}
	now := time.Now()
	t.mu.Lock()
	defer t.mu.Unlock()
	key := origin + "\n" + ua
	row := t.rows[key]
	if row == nil {
		row = &clientRecord{origin: origin, userAgent: ua, firstSeen: now}
		t.rows[key] = row
		if len(t.rows) > clientsMax {
			// the longest unseen one goes
			var oldestKey string
			var oldest time.Time
			for k, r := range t.rows {
				r.mu.Lock()
				seen := r.lastSeen
				r.mu.Unlock()
				if k != key && (oldestKey == "" || seen.Before(oldest)) {
					oldestKey, oldest = k, seen
				}
			}
			delete(t.rows, oldestKey)
		}
	}
	row.mu.Lock()
	row.lastSeen = now
	row.requests++
	row.mu.Unlock()
	return row
}

func (t *clientTable) snapshot(since time.Time) map[string]any {
	t.mu.Lock()
	rows := make([]*clientRecord, 0, len(t.rows))
	for _, row := range t.rows {
		rows = append(rows, row)
	}
	t.mu.Unlock()
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		row.mu.Lock()
		out = append(out, map[string]any{
			"origin":     row.origin,
			"user_agent": row.userAgent,
			"first_seen": row.firstSeen.UTC().Format(time.RFC3339Nano),
			"last_seen":  row.lastSeen.UTC().Format(time.RFC3339Nano),
			"requests":   row.requests,
			"writes":     row.writes,
			"live":       row.live,
		})
		row.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i]["last_seen"].(string) > out[j]["last_seen"].(string) })
	return map[string]any{"since_ms": since.UnixMilli(), "clients": out}
}
