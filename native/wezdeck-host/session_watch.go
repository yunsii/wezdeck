package main

// Session change push: a page reading a session hears that its transcript
// (or attention.json, its status) changed at once instead of on its next
// detail poll (1 s busy / 2.5 s idle, session-detail-read.ts). Every
// `session` read registers its transcript here; a 100 ms stat loop over the
// registered files tells the process's pages `session.changed {id}` (the
// relay over its client links, the local entry over /events). Only the id
// goes out — the page fetches the change with its usual `since` read — and
// the poll stays as the fallback. Orca's chat view does the same with an
// fs watch, a 40 ms debounce and a 1 s stat check (stablyai/orca,
// transcript-native-chat); a stat loop over a handful of files is simpler
// and works on every filesystem the transcripts live on.

import (
	"context"
	"encoding/json"
	"os"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

const (
	sessionWatchTick = 100 * time.Millisecond
	// attention.json can sit on /mnt/c (a 9p stat costs ms): checked less often
	sessionWatchStatusTick = 250 * time.Millisecond
	// a session no page asked about for this long is dropped (pages poll
	// every 2.5 s at most while shown)
	sessionWatchIdle = 30 * time.Second
)

type fileMark struct {
	size int64
	mod  time.Time
}

func markOf(path string) (fileMark, bool) {
	st, err := os.Stat(path)
	if err != nil {
		return fileMark{}, false
	}
	return fileMark{st.Size(), st.ModTime()}, true
}

type watchedSession struct {
	path  string
	mark  fileMark
	asked time.Time
}

type sessionWatcher struct {
	mu       sync.Mutex
	items    map[string]*watchedSession
	status   fileMark
	statusAt time.Time
}

var sessionWatch = &sessionWatcher{items: map[string]*watchedSession{}}

// touch: a page read session `id`, whose transcript is `path` ("" when it
// has none yet: its status is still watched through attention.json).
func (w *sessionWatcher) touch(id, path string, now time.Time) {
	w.mu.Lock()
	defer w.mu.Unlock()
	item := w.items[id]
	if item == nil || item.path != path {
		item = &watchedSession{path: path}
		if path != "" {
			item.mark, _ = markOf(path)
		}
		w.items[id] = item
	}
	item.asked = now
}

// scan: the sessions whose transcript changed since the last scan; any=true
// when attention.json changed (every watched page may have a new status).
func (w *sessionWatcher) scan(now time.Time, statusPath string) (changed []string, any bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for id, item := range w.items {
		if now.Sub(item.asked) > sessionWatchIdle {
			delete(w.items, id)
			continue
		}
		if item.path == "" {
			continue
		}
		if mark, ok := markOf(item.path); ok && mark != item.mark {
			item.mark = mark
			changed = append(changed, id)
		}
	}
	if len(w.items) == 0 || statusPath == "" || now.Sub(w.statusAt) < sessionWatchStatusTick {
		return changed, false
	}
	w.statusAt = now
	mark, ok := markOf(statusPath)
	if ok && mark != w.status {
		seeded := !w.status.mod.IsZero()
		w.status = mark
		any = seeded
	}
	return changed, any
}

// run calls notify("") for a status change (any watched session) or
// notify(id) for each changed transcript, until ctx ends.
func (w *sessionWatcher) run(ctx context.Context, notify func(id string)) {
	ticker := time.NewTicker(sessionWatchTick)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			changed, any := w.scan(now, attention.File())
			if any {
				notify("")
				continue
			}
			for _, id := range changed {
				notify(id)
			}
		}
	}
}

// pushSessionChanged tells the relay's pages that session `id` ("" = any
// watched one) changed: {t:"session.changed", data:{id}}.
func (r *relay) pushSessionChanged(id string) {
	data, _ := json.Marshal(map[string]string{"id": id})
	r.pushToClients(relayFrame{T: "session.changed", Data: data})
}
