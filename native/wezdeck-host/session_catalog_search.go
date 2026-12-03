package main

import (
	"encoding/json"
	"errors"
	"os"
	"sort"
	"strings"
	"time"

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
	Score   int    `json:"-"`
}

func catalogMatch(entry catalogEntry, query string) (int, string) {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return 0, ""
	}
	fields := []struct {
		value string
		score int
	}{
		{entry.Title, 8}, {entry.Prompt, 5}, {entry.ID, 4},
		{entry.Profile, 3}, {entry.Agent, 3}, {entry.RepoLabel, 2},
		{entry.Worktree, 2}, {entry.Cwd, 1},
	}
	for _, task := range entry.Tasks {
		fields = append(fields, struct {
			value string
			score int
		}{task.Text, 7})
	}
	score := 0
	for _, term := range terms {
		best := 0
		for _, field := range fields {
			if strings.Contains(strings.ToLower(field.value), term) && field.score > best {
				best = field.score
			}
		}
		if best == 0 {
			return 0, ""
		}
		score += best
	}
	for i := len(entry.Tasks) - 1; i >= 0; i-- {
		for _, term := range terms {
			if strings.Contains(strings.ToLower(entry.Tasks[i].Text), term) {
				return score, entry.Tasks[i].Text
			}
		}
	}
	return score, ""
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
	results := make([]catalogSearchItem, 0)
	live, _ := liveSessions()
	{
		worktreeAlive := map[string]bool{}
		profiles := map[string]bool{}
		for _, entry := range entries {
			if sessionWasClosed(entry.ID) && !sessionArchiveAvailable(entry.ID, time.Now()) {
				continue
			}
			alive, checked := worktreeAlive[entry.Cwd]
			if !checked {
				info, err := os.Stat(entry.Cwd)
				alive = err == nil && info.IsDir()
				worktreeAlive[entry.Cwd] = alive
			}
			if !alive {
				_, alive = archivedCheckoutBranch(entry)
			}
			if !alive {
				continue
			}
			score, matchedTask := catalogMatch(entry, request.Query)
			if request.Query != "" && score == 0 {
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
			results = append(results, catalogSearchItem{
				Key: entry.Key, ID: entry.ID, Agent: entry.Agent, Profile: entry.Profile,
				Worktree: entry.Worktree, RepoLabel: entry.RepoLabel, Title: entry.Title,
				Prompt: entry.Prompt, MatchedTask: matchedTask, TaskCount: len(entry.Tasks),
				At: entry.At, Open: open, CanResume: open || allowed, Score: score,
			})
		}
		sort.Slice(results, func(i, j int) bool {
			if results[i].Score != results[j].Score {
				return results[i].Score > results[j].Score
			}
			return results[i].At > results[j].At
		})
	}
	liveIDs := make(map[string]bool, len(live))
	for id := range live {
		liveIDs[id] = true
	}
	results = groupSearchBySession(results, currentSessionStore(), liveIDs)
	total := len(results)
	if elapsed := time.Since(started); elapsed >= 150*time.Millisecond {
		hostlog.Logf("session_catalog", "outcome=search query_chars=%d results=%d ms=%d",
			len([]rune(request.Query)), total, elapsed.Milliseconds())
	}
	if request.Offset >= total {
		results = []catalogSearchItem{}
	} else {
		results = results[request.Offset:min(total, request.Offset+request.Limit)]
	}
	return map[string]any{"v": 1, "ok": true, "items": results, "total": total,
		"indexing": scanning, "indexed_at": indexedAt}, nil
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
	open := historyTargetOpen(entry.ID, entry.Cwd, entry.Profile, live)
	return map[string]any{"v": 1, "ok": true, "item": map[string]any{
		"key": entry.Key, "id": entry.ID, "agent": entry.Agent, "profile": entry.Profile,
		"worktree": entry.Worktree, "repo_label": entry.RepoLabel, "title": entry.Title,
		"prompt": entry.Prompt, "tasks": entry.Tasks, "task_kind": entry.TaskKind,
		"at": entry.At, "open": open, "can_resume": open || validateNewSessionAgent(entry.Profile, false) == nil,
	}}, nil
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
				out[at].Open, out[at].CanResume = true, true
			}
			continue
		}
		item.Session, item.Chats = sid, 1
		if ws := store.Sessions[sid]; ws != nil && !item.Open {
			for _, c := range ws.Chats {
				if live[c.AgentID] {
					item.Open, item.CanResume = true, true
					break
				}
			}
		}
		index[sid] = len(out)
		out = append(out, item)
	}
	return out
}
