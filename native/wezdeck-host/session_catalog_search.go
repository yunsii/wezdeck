package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

type catalogSearchItem struct {
	Key         string `json:"key"`
	ID          string `json:"id"`
	Agent       string `json:"agent"`
	Profile     string `json:"profile"`
	Worktree    string `json:"worktree"`
	RepoLabel   string `json:"repo_label"`
	Title       string `json:"title,omitempty"`
	Prompt      string `json:"prompt,omitempty"`
	MatchedTask string `json:"matched_task,omitempty"`
	TaskCount   int    `json:"task_count"`
	At          int64  `json:"at"`
	Open        bool   `json:"open"`
	CanResume   bool   `json:"can_resume"`
	// Session: the WezDeck session this chat belongs to; Chats: how many of
	// its chats matched (docs/session-identity.md). One result per session.
	Session string `json:"session,omitempty"`
	Chats   int    `json:"chats,omitempty"`
	// Earlier: the session is open, but on another chat than this one
	Earlier bool `json:"earlier,omitempty"`
	Score   int  `json:"-"`
}

// catalogMatch scores an entry against every term of the query (0 = some
// term missed). aliases: the entry repository's other names (the ticket
// targets' aliases, so "pollo" finds ai-video-collection).
func catalogMatch(entry catalogEntry, query string, aliases ...string) (int, string) {
	matched, score, task := catalogTerms(entry, query, aliases)
	if matched == 0 || matched < len(strings.Fields(query)) {
		return 0, ""
	}
	return score, task
}

// catalogTerms: how many of the query's terms hit some field of the entry,
// their summed field weights, and the newest task holding a hit.
func catalogTerms(entry catalogEntry, query string, aliases []string) (int, int, string) {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return 0, 0, ""
	}
	fields := []struct {
		value string
		score int
	}{
		{entry.Title, 8}, {entry.Prompt, 5}, {entry.ID, 4},
		{entry.Profile, 3}, {entry.Agent, 3}, {entry.RepoLabel, 2},
		{strings.Join(aliases, " "), 2}, {entry.Worktree, 2}, {entry.Cwd, 1},
	}
	for _, task := range entry.Tasks {
		fields = append(fields, struct {
			value string
			score int
		}{task.Text, 7})
	}
	matched, score := 0, 0
	hit := map[string]bool{}
	for _, term := range terms {
		best := 0
		for _, field := range fields {
			if strings.Contains(strings.ToLower(field.value), term) && field.score > best {
				best = field.score
			}
		}
		if best > 0 {
			matched++
			score += best
			hit[term] = true
		}
	}
	for i := len(entry.Tasks) - 1; i >= 0; i-- {
		for term := range hit {
			if strings.Contains(strings.ToLower(entry.Tasks[i].Text), term) {
				return matched, score, entry.Tasks[i].Text
			}
		}
	}
	return matched, score, ""
}

// repoAliases: each ticket target's repository root → its key and aliases.
func repoAliases() map[string][]string {
	out := map[string][]string{}
	for _, t := range ticketTargets() {
		if t.Path == "" {
			continue
		}
		names := []string{t.Key}
		for _, a := range t.Aliases {
			if !slices.Contains(names, a) {
				names = append(names, a)
			}
		}
		out[filepath.Clean(t.Path)] = names
	}
	return out
}

func aliasesOf(entry catalogEntry, aliases map[string][]string) []string {
	if names, ok := aliases[filepath.Clean(entry.RepoRoot)]; ok && entry.RepoRoot != "" {
		return names
	}
	for root, names := range aliases {
		if filepath.Base(root) == entry.RepoLabel {
			return names
		}
	}
	return nil
}

// catalogCandidate: a conversation the search may show — its worktree or
// archived checkout still there, its transcript still on disk.
type catalogCandidate struct {
	Entry catalogEntry
	Item  catalogSearchItem
}

// catalogCandidates lists the entries `keep` accepts (score 0 = drop),
// cheap checks first so a query stats only what it matched.
func catalogCandidates(entries map[string]catalogEntry, live map[string]attention.Entry,
	keep func(catalogEntry) (int, string)) []catalogCandidate {
	out := make([]catalogCandidate, 0)
	worktreeAlive := map[string]bool{}
	profiles := map[string]bool{}
	closed, archive := closedSessionsSet(), newArchiveProbe()
	for _, entry := range entries {
		score, matchedTask := keep(entry)
		if score == 0 || (closed[entry.ID] && archive.marker(entry.ID) == nil) {
			continue
		}
		alive, checked := worktreeAlive[entry.Cwd]
		if !checked {
			info, err := os.Stat(entry.Cwd)
			alive = err == nil && info.IsDir()
			worktreeAlive[entry.Cwd] = alive
		}
		if !alive {
			_, alive = archive.branch(entry)
		}
		if !alive {
			continue
		}
		if info, err := os.Stat(entry.Path); err != nil || !info.Mode().IsRegular() {
			continue
		}
		open := historyTargetOpen(entry.ID, entry.Cwd, entry.Profile, live)
		allowed, checked := profiles[entry.Profile]
		if !checked {
			allowed = validateNewSessionAgent(entry.Profile, false) == nil
			profiles[entry.Profile] = allowed
		}
		out = append(out, catalogCandidate{Entry: entry, Item: catalogSearchItem{
			Key: entry.Key, ID: entry.ID, Agent: entry.Agent, Profile: entry.Profile,
			Worktree: entry.Worktree, RepoLabel: entry.RepoLabel, Title: entry.Title,
			Prompt: entry.Prompt, MatchedTask: matchedTask, TaskCount: len(entry.Tasks),
			At: entry.At, Open: open, CanResume: open || allowed, Score: score,
		}})
	}
	return out
}

func rankCandidates(found []catalogCandidate) []catalogSearchItem {
	results := make([]catalogSearchItem, 0, len(found))
	for _, c := range found {
		results = append(results, c.Item)
	}
	sort.Slice(results, func(i, j int) bool {
		if results[i].Score != results[j].Score {
			return results[i].Score > results[j].Score
		}
		return results[i].At > results[j].At
	})
	return results
}

func searchSessions(args json.RawMessage) (any, error) {
	started := time.Now()
	var request struct {
		Query  string `json:"q"`
		Offset int    `json:"offset"`
		Limit  int    `json:"limit"`
	}
	if json.Unmarshal(args, &request) != nil {
		return nil, errors.New("session.search: bad arguments")
	}
	request.Query = strings.TrimSpace(request.Query)
	if len([]rune(request.Query)) > 160 || request.Offset < 0 || request.Offset > 100000 {
		return nil, errors.New("session.search: invalid query or offset")
	}
	if request.Limit <= 0 || request.Limit > 80 {
		request.Limit = 40
	}
	entries, indexedAt, scanning := catalogSnapshot()
	live, _ := liveSessions()
	aliases := repoAliases()
	terms := len(strings.Fields(request.Query))
	results := rankCandidates(catalogCandidates(entries, live, func(entry catalogEntry) (int, string) {
		if request.Query == "" {
			return 1, ""
		}
		return catalogMatch(entry, request.Query, aliasesOf(entry, aliases)...)
	}))
	// no row holds every term: rows holding most of them, most first — a
	// remembered word that is in no field ("pollo zod 升级") no longer
	// empties the search
	partial := false
	if len(results) == 0 && terms > 1 {
		partial = true
		results = rankCandidates(catalogCandidates(entries, live, func(entry catalogEntry) (int, string) {
			matched, score, task := catalogTerms(entry, request.Query, aliasesOf(entry, aliases))
			if matched == 0 {
				return 0, ""
			}
			return matched*100 + score, task
		}))
		partial = len(results) > 0
	}
	liveIDs := make(map[string]bool, len(live))
	for id := range live {
		liveIDs[id] = true
	}
	results = groupSearchBySession(results, currentSessionStore(), liveIDs)
	total := len(results)
	if elapsed := time.Since(started); elapsed >= 150*time.Millisecond || partial {
		hostlog.Logf("session_catalog", "outcome=search query_chars=%d results=%d partial=%t ms=%d",
			len([]rune(request.Query)), total, partial, elapsed.Milliseconds())
	}
	if request.Offset >= total {
		results = []catalogSearchItem{}
	} else {
		results = results[request.Offset:min(total, request.Offset+request.Limit)]
	}
	return map[string]any{"v": 1, "ok": true, "items": results, "total": total,
		"partial": partial, "indexing": scanning, "indexed_at": indexedAt}, nil
}

func catalogEntryForKey(key string) (catalogEntry, error) {
	entries, _, _ := catalogSnapshot()
	entry, ok := entries[key]
	if !ok || key != catalogKey(entry.Profile, entry.ID) {
		return catalogEntry{}, errors.New("conversation was not found in the session catalog")
	}
	if err := catalogEntryValid(entry); err != nil {
		return catalogEntry{}, err
	}
	return entry, nil
}

func searchSessionDetail(args json.RawMessage) (any, error) {
	var request struct {
		Key string `json:"key"`
	}
	if json.Unmarshal(args, &request) != nil || len(request.Key) > 120 {
		return nil, errors.New("session.search.detail: bad arguments")
	}
	entry, err := catalogEntryForKey(request.Key)
	if err != nil {
		return nil, err
	}
	live, _ := liveSessions()
	session, open := catalogEntrySession(entry, live)
	return map[string]any{"v": 1, "ok": true, "item": map[string]any{
		"key": entry.Key, "id": entry.ID, "agent": entry.Agent, "profile": entry.Profile,
		"worktree": entry.Worktree, "repo_label": entry.RepoLabel, "title": entry.Title,
		"prompt": entry.Prompt, "tasks": entry.Tasks, "task_kind": entry.TaskKind,
		"session": session, "can_fork": catalogEntryCanFork(entry, open, live),
		"at": entry.At, "open": open, "can_resume": open || validateNewSessionAgent(entry.Profile, false) == nil,
	}}, nil
}

// catalogEntrySession: the WezDeck session holding this chat, and whether it
// runs now — the same answer the result row gives (groupSearchBySession).
func catalogEntrySession(entry catalogEntry, live map[string]attention.Entry) (string, bool) {
	liveIDs := make(map[string]bool, len(live))
	for id := range live {
		liveIDs[id] = true
	}
	item := groupSearchBySession([]catalogSearchItem{{ID: entry.ID,
		Open: historyTargetOpen(entry.ID, entry.Cwd, entry.Profile, live)}}, currentSessionStore(), liveIDs)[0]
	return item.Session, item.Open
}

// groupSearchBySession keeps one result per WezDeck session, in rank order:
// its best-matching chat (what the row and preview show, and what Resume
// reopens), open when any of its chats runs, so a live session opens
// instead of resuming an earlier chat into its pane.
// live: chats running now; any of them, matched or not, makes its session
// open.
func groupSearchBySession(results []catalogSearchItem, store *sessionStore, live map[string]bool) []catalogSearchItem {
	out := make([]catalogSearchItem, 0, len(results))
	index := map[string]int{}
	for _, item := range results {
		sid := store.ByAgent[item.ID]
		if sid == "" {
			sid = item.ID
		}
		if at, seen := index[sid]; seen {
			out[at].Chats++
			if item.Open {
				out[at].Earlier = out[at].Earlier || !out[at].Open
				out[at].Open, out[at].CanResume = true, true
			}
			continue
		}
		item.Session, item.Chats = sid, 1
		if ws := store.Sessions[sid]; ws != nil && !item.Open {
			for _, c := range ws.Chats {
				if live[c.AgentID] {
					item.Open, item.CanResume, item.Earlier = true, true, true
					break
				}
			}
		}
		index[sid] = len(out)
		out = append(out, item)
	}
	return out
}
