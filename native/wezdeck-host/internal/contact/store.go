package contact

// The contact cache on disk: every search for an `@` candidate costs two
// lark-cli calls (1.2–3.5 s, 2026-12-09), and the memory-only cache was gone
// after each relay restart (every release) — 6 hits in 30 queries. Kept
// here: the results of each query and everyone those results named, so a
// restarted host still answers a repeated query at once, and a `local`
// query matches people seen before without calling lark-cli at all. One
// 0600 file, bound to the verified identity: a different identity starts it
// over.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	storeMaxQueries = 500
	storeMaxPeople  = 2000
	localLimit      = 10
)

type storedQuery struct {
	At    int64               `json:"at"` // unix ms
	Items []contactSuggestion `json:"items"`
}

type storedPerson struct {
	contactSuggestion
	Seen int64 `json:"seen"` // unix ms, last returned by a search
}

type storeFile struct {
	V          int                    `json:"v"`
	Identity   string                 `json:"identity"`
	VerifiedAt int64                  `json:"verified_at"`
	Queries    map[string]storedQuery `json:"queries"`
	People     []storedPerson         `json:"people"`
}

// cachePath: WEZDECK_CONTACT_CACHE, else the host's state dir.
func cachePath() string {
	if p := os.Getenv("WEZDECK_CONTACT_CACHE"); p != "" {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".local/state/wezdeck/contact-cache.json")
}

// loadStoreLocked fills the memory cache from disk once per path (caller
// holds contactSuggestCache).
func loadStoreLocked() {
	path := cachePath()
	if contactSuggestCache.loadedFrom == path {
		return
	}
	contactSuggestCache.loadedFrom = path
	contactSuggestCache.people = nil
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var f storeFile
	if json.Unmarshal(raw, &f) != nil || f.V != 1 || len(f.Identity) != 64 {
		return
	}
	contactSuggestCache.verifiedKey = f.Identity
	contactSuggestCache.verifiedAt = time.UnixMilli(f.VerifiedAt)
	for key, q := range f.Queries {
		if strings.HasPrefix(key, f.Identity+"\x00") {
			contactSuggestCache.items[key] = contactCacheEntry{At: time.UnixMilli(q.At), Items: q.Items}
		}
	}
	contactSuggestCache.people = f.People
}

// saveStoreLocked writes the memory cache to disk (caller holds the lock).
func saveStoreLocked() {
	path := cachePath()
	if path == "" || contactSuggestCache.verifiedKey == "" {
		return
	}
	f := storeFile{V: 1, Identity: contactSuggestCache.verifiedKey,
		VerifiedAt: contactSuggestCache.verifiedAt.UnixMilli(),
		Queries:    map[string]storedQuery{}, People: contactSuggestCache.people}
	for key, e := range contactSuggestCache.items {
		if strings.HasPrefix(key, f.Identity+"\x00") {
			f.Queries[key] = storedQuery{At: e.At.UnixMilli(), Items: e.Items}
		}
	}
	raw, err := json.Marshal(f)
	if err != nil {
		return
	}
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".contact-cache-*")
	if err != nil {
		return
	}
	_, werr := tmp.Write(raw)
	cerr := tmp.Close()
	if werr != nil || cerr != nil || os.Chmod(tmp.Name(), 0o600) != nil || os.Rename(tmp.Name(), path) != nil {
		_ = os.Remove(tmp.Name())
	}
}

// evictQueriesLocked keeps the newest storeMaxQueries results.
func evictQueriesLocked() {
	over := len(contactSuggestCache.items) - storeMaxQueries
	if over <= 0 {
		return
	}
	type aged struct {
		key string
		at  time.Time
	}
	all := make([]aged, 0, len(contactSuggestCache.items))
	for k, e := range contactSuggestCache.items {
		all = append(all, aged{k, e.At})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].at.Before(all[j].at) })
	for _, a := range all[:over] {
		delete(contactSuggestCache.items, a.key)
	}
}

func personKey(p contactSuggestion) string {
	if p.Email != "" {
		return "e:" + strings.ToLower(p.Email)
	}
	return "n:" + strings.ToLower(p.Name) + "\x00" + p.DefaultName
}

// rememberPeopleLocked: everyone a search returned, newest first.
func rememberPeopleLocked(items []contactSuggestion, now time.Time) {
	if len(items) == 0 {
		return
	}
	fresh := make([]storedPerson, 0, len(items)+len(contactSuggestCache.people))
	seen := map[string]bool{}
	for _, it := range items {
		k := personKey(it)
		if !seen[k] {
			seen[k] = true
			fresh = append(fresh, storedPerson{contactSuggestion: it, Seen: now.UnixMilli()})
		}
	}
	for _, p := range contactSuggestCache.people {
		if k := personKey(p.contactSuggestion); !seen[k] {
			seen[k] = true
			fresh = append(fresh, p)
		}
	}
	if len(fresh) > storeMaxPeople {
		fresh = fresh[:storeMaxPeople]
	}
	contactSuggestCache.people = fresh
}

// localMatchesLocked: people seen before whose name, default name or email
// holds the query — a prefix of any first, then the most recently seen.
func localMatchesLocked(query string) []contactSuggestion {
	q := strings.ToLower(query)
	type hit struct {
		p    storedPerson
		rank int
	}
	var hits []hit
	for _, p := range contactSuggestCache.people {
		rank := -1
		for _, field := range []string{p.Name, p.DefaultName, p.Email} {
			f := strings.ToLower(field)
			switch {
			case f == "":
			case strings.HasPrefix(f, q):
				rank = 0
			case rank < 0 && strings.Contains(f, q):
				rank = 1
			}
		}
		if rank >= 0 {
			hits = append(hits, hit{p, rank})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].rank != hits[j].rank {
			return hits[i].rank < hits[j].rank
		}
		return hits[i].p.Seen > hits[j].p.Seen
	})
	out := make([]contactSuggestion, 0, localLimit)
	for _, h := range hits {
		if len(out) == localLimit {
			break
		}
		out = append(out, h.p.contactSuggestion)
	}
	return out
}
