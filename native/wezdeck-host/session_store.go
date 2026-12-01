package main

// WezDeck sessions (docs/session-identity.md): one Web row with a stable id
// owned by WezDeck, holding an ordered chain of chats (agent session ids).
// /new, /clear, resume, restart, agent switch and pending-* → real ids append
// or rename a chat; they never create a session. Phase 1 step 1 runs this in
// shadow: the list binds every live chat and reports the id as `wd_session`,
// while all Web behavior still keys on the agent id.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const sessionStoreVersion = 1

type wdPane struct {
	Socket      string `json:"socket,omitempty"`
	TmuxSession string `json:"tmux_session,omitempty"`
	Pane        string `json:"pane,omitempty"`
}

type wdChat struct {
	AgentID   string `json:"agent_id"`
	Family    string `json:"family,omitempty"`
	StartedAt int64  `json:"started_at"`
	Reason    string `json:"reason"`
}

type wdSession struct {
	ID         string   `json:"id"`
	CreatedAt  int64    `json:"created_at"`
	ArchivedAt int64    `json:"archived_at,omitempty"`
	Worktree   string   `json:"worktree,omitempty"`
	Pane       wdPane   `json:"pane"`
	Chats      []wdChat `json:"chats"`
}

func (s *wdSession) current() *wdChat {
	if len(s.Chats) == 0 {
		return nil
	}
	return &s.Chats[len(s.Chats)-1]
}

type sessionStore struct {
	Version  int                   `json:"version"`
	Sessions map[string]*wdSession `json:"sessions"`
	// agent session id → WezDeck session id
	ByAgent map[string]string `json:"by_agent"`
}

func newSessionStore() *sessionStore {
	return &sessionStore{Version: sessionStoreVersion, Sessions: map[string]*wdSession{}, ByAgent: map[string]string{}}
}

func sessionStorePath() string {
	if path := os.Getenv("WEZDECK_SESSIONS_FILE"); path != "" {
		return path
	}
	// A test stack with its own attention fixture keeps sessions beside it,
	// like the catalog, so it never writes the operator's file.
	if path := os.Getenv("WEZDECK_ATTENTION_FILE"); path != "" {
		return path + ".sessions.json"
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezdeck", "sessions.json")
}

func readSessionStore(path string) (*sessionStore, bool, error) {
	body, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return newSessionStore(), false, nil
	}
	if err != nil {
		return nil, false, err
	}
	s := newSessionStore()
	if json.Unmarshal(body, s) != nil || s.Sessions == nil {
		return nil, true, errors.New("invalid sessions file")
	}
	if s.ByAgent == nil {
		s.ByAgent = map[string]string{}
	}
	return s, true, nil
}

func saveSessionStore(path string, s *sessionStore) error {
	body, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return writePrivateFile(path, append(body, '\n'))
}

var sessionStoreCache struct {
	sync.Mutex
	path  string
	mtime time.Time
	size  int64
	store *sessionStore
}

// cachedSessionStore: the store as last written, reread only when the file
// changes (the list polls every few seconds from every client).
func cachedSessionStore(path string) (*sessionStore, bool) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, false
	}
	c := &sessionStoreCache
	c.Lock()
	defer c.Unlock()
	if c.store != nil && c.path == path && c.mtime.Equal(info.ModTime()) && c.size == info.Size() {
		return c.store, true
	}
	s, _, err := readSessionStore(path)
	if err != nil {
		return nil, false
	}
	c.path, c.mtime, c.size, c.store = path, info.ModTime(), info.Size(), s
	return s, true
}

func newWDSessionID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("s_%011x%s", time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}

// chatObservation: one live chat the list saw in a pane.
type chatObservation struct {
	AgentID  string
	Family   string
	Prev     string // agent id this one replaced in the pane (ReplacedFrom)
	Pane     wdPane
	Worktree string
}

type bindOutcome struct {
	Session string
	Outcome string // created | appended | renamed | rebound
	Reason  string
}

// bindChat is the single binding rule (docs/session-identity.md#binding-rule).
// It mutates s and reports what changed; "" Outcome means already bound.
func bindChat(s *sessionStore, o chatObservation, now int64) bindOutcome {
	if sid, ok := s.ByAgent[o.AgentID]; ok {
		if ws := s.Sessions[sid]; ws != nil {
			if o.Pane.Pane != "" && paneMoved(ws.Pane, o.Pane) {
				claimPane(s, ws, o.Pane)
				return bindOutcome{Session: sid, Outcome: "rebound", Reason: "pane_moved"}
			}
			return bindOutcome{Session: sid}
		}
	}
	target := ""
	if o.Prev != "" {
		target = s.ByAgent[o.Prev]
	}
	if target == "" && o.Pane.Pane != "" {
		target = sessionBoundToPane(s, o.Pane, o.Worktree)
	}
	if ws := s.Sessions[target]; ws != nil {
		if o.Pane.Pane != "" {
			claimPane(s, ws, o.Pane)
		}
		if cur := ws.current(); cur != nil && isPendingSessionID(cur.AgentID) && !isPendingSessionID(o.AgentID) {
			delete(s.ByAgent, cur.AgentID)
			cur.AgentID = o.AgentID
			if o.Family != "" {
				cur.Family = o.Family
			}
			s.ByAgent[o.AgentID] = ws.ID
			return bindOutcome{Session: ws.ID, Outcome: "renamed", Reason: "pending_resolved"}
		}
		reason := "new_chat"
		if cur := ws.current(); cur != nil && o.Family != "" && cur.Family != "" && cur.Family != o.Family {
			reason = "switch"
		} else if o.Prev != "" {
			reason = "clear"
		}
		ws.Chats = append(ws.Chats, wdChat{AgentID: o.AgentID, Family: o.Family, StartedAt: now, Reason: reason})
		s.ByAgent[o.AgentID] = ws.ID
		return bindOutcome{Session: ws.ID, Outcome: "appended", Reason: reason}
	}
	ws := &wdSession{ID: newWDSessionID(), CreatedAt: now, Worktree: o.Worktree, Pane: o.Pane,
		Chats: []wdChat{{AgentID: o.AgentID, Family: o.Family, StartedAt: now, Reason: "start"}}}
	s.Sessions[ws.ID] = ws
	s.ByAgent[o.AgentID] = ws.ID
	if o.Pane.Pane != "" {
		claimPane(s, ws, o.Pane)
	}
	return bindOutcome{Session: ws.ID, Outcome: "created", Reason: "start"}
}

// paneMoved ignores a tmux session name one side did not record.
func paneMoved(a, b wdPane) bool {
	if a.Pane != b.Pane || a.Socket != b.Socket {
		return true
	}
	return a.TmuxSession != "" && b.TmuxSession != "" && a.TmuxSession != b.TmuxSession
}

// claimPane binds ws to pane and unbinds any other session from it: a pane
// runs one session at a time.
func claimPane(s *sessionStore, ws *wdSession, pane wdPane) {
	for _, other := range s.Sessions {
		if other != ws && other.Pane.Pane != "" && !paneMoved(other.Pane, pane) {
			other.Pane = wdPane{}
		}
	}
	if pane.TmuxSession == "" {
		pane.TmuxSession = ws.Pane.TmuxSession
	}
	ws.Pane = pane
	ws.ArchivedAt = 0
}

// sessionBoundToPane: the unarchived session on this pane. tmux renumbers
// panes after a server restart, so the worktree must agree when known.
func sessionBoundToPane(s *sessionStore, pane wdPane, worktree string) string {
	best, bestAt := "", int64(-1)
	for id, ws := range s.Sessions {
		if ws.ArchivedAt != 0 || ws.Pane.Pane == "" || paneMoved(ws.Pane, pane) {
			continue
		}
		if worktree != "" && ws.Worktree != "" && ws.Worktree != worktree {
			continue
		}
		at := ws.CreatedAt
		if cur := ws.current(); cur != nil {
			at = cur.StartedAt
		}
		if at > bestAt {
			best, bestAt = id, at
		}
	}
	return best
}

// migrateSessionStore builds sessions from the attention archive the first
// time: each cleared_to chain becomes one session, and a pinned or annotated
// transcript without one becomes an archived session.
func migrateSessionStore(recent []recentEntry, saved map[string]bool, now int64) *sessionStore {
	s := newSessionStore()
	chain := append([]recentEntry(nil), recent...)
	sort.SliceStable(chain, func(i, j int) bool { return chain[i].ArchivedTS < chain[j].ArchivedTS })
	for _, r := range chain {
		if r.SessionID == "" || isPendingSessionID(r.SessionID) || !sessionIDPattern.MatchString(r.SessionID) {
			continue
		}
		pane := wdPane{Socket: r.TmuxSocket, TmuxSession: r.TmuxSession, Pane: r.TmuxPane}
		at := r.ArchivedTS
		if at == 0 {
			at = now
		}
		if _, ok := s.ByAgent[r.SessionID]; !ok {
			bindChat(s, chatObservation{AgentID: r.SessionID, Pane: pane}, at)
		}
		next := r.ClearedTo
		if next != "" && next != r.SessionID && !isPendingSessionID(next) && sessionIDPattern.MatchString(next) {
			if _, ok := s.ByAgent[next]; !ok {
				bindChat(s, chatObservation{AgentID: next, Prev: r.SessionID, Pane: pane}, at)
			}
		}
	}
	for id := range saved {
		if _, ok := s.ByAgent[id]; ok || isPendingSessionID(id) {
			continue
		}
		res := bindChat(s, chatObservation{AgentID: id}, now)
		s.Sessions[res.Session].ArchivedAt = now
	}
	return s
}

// bindLiveChats binds what the list saw and returns agent id → session id.
// The common poll changes nothing and takes no lock.
func bindLiveChats(obs []chatObservation, recent []recentEntry, saved func() map[string]bool) map[string]string {
	path := sessionStorePath()
	if s, ok := cachedSessionStore(path); ok && allBound(s, obs) {
		return sessionIDsFor(s, obs)
	}
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		relayLogf("session_store", "outcome=lock_failed err=%q", err)
		return nil
	}
	defer unlock()
	s, existed, err := readSessionStore(path)
	now := time.Now().UnixMilli()
	switch {
	case err != nil:
		relayLogf("session_store", "outcome=rebuilt err=%q", err)
		s = migrateSessionStore(recent, saved(), now)
	case !existed:
		s = migrateSessionStore(recent, saved(), now)
		relayLogf("session_store", "outcome=migrated sessions=%d chats=%d", len(s.Sessions), len(s.ByAgent))
	}
	changed := !existed || err != nil
	for _, o := range obs {
		res := bindChat(s, o, now)
		if res.Outcome != "" {
			changed = true
			relayLogf("session_bind", "outcome=%s session=%s chat=%s prev=%s family=%s reason=%s pane=%s",
				res.Outcome, res.Session, o.AgentID, o.Prev, o.Family, res.Reason, o.Pane.Pane)
		}
	}
	if changed {
		if err := saveSessionStore(path, s); err != nil {
			relayLogf("session_store", "outcome=save_failed err=%q", err)
		}
	}
	return sessionIDsFor(s, obs)
}

func allBound(s *sessionStore, obs []chatObservation) bool {
	for _, o := range obs {
		sid, ok := s.ByAgent[o.AgentID]
		if !ok {
			return false
		}
		ws := s.Sessions[sid]
		if ws == nil || (o.Pane.Pane != "" && paneMoved(ws.Pane, o.Pane)) {
			return false
		}
	}
	return true
}

func sessionIDsFor(s *sessionStore, obs []chatObservation) map[string]string {
	out := make(map[string]string, len(obs))
	for _, o := range obs {
		out[o.AgentID] = s.ByAgent[o.AgentID]
	}
	return out
}

// bindListedChats binds each card that runs in a pane and fills wd_session.
// Saved-history rows (no pane, no entry) are looked up only; migration
// already gave them a session.
func bindListedChats(cards []sessionCard, entries map[string]attentionEntry, recent []recentEntry, pins map[string]int64, annotations map[string]sessionAnnotation) {
	var obs []chatObservation
	seen := map[string]bool{}
	for _, c := range cards {
		e, live := entries[c.ID]
		// A card whose agent exited to a shell has no pane on the card, but
		// its entry still names the pane the session lives in.
		pane := c.TmuxPane
		if pane == "" && live {
			pane = e.TmuxPane
		}
		if pane == "" || seen[c.ID] || !sessionIDPattern.MatchString(c.ID) {
			continue
		}
		seen[c.ID] = true
		family := c.Agent
		if family == "agent" {
			family = ""
		}
		obs = append(obs, chatObservation{AgentID: c.ID, Family: family, Prev: e.ReplacedFrom,
			Pane: wdPane{Socket: e.TmuxSocket, TmuxSession: c.TmuxSession, Pane: pane}, Worktree: c.Worktree})
	}
	ids := bindLiveChats(obs, recent, func() map[string]bool { return savedSessionIDs(pins, annotations) })
	s, _ := cachedSessionStore(sessionStorePath())
	for i := range cards {
		if sid := ids[cards[i].ID]; sid != "" {
			cards[i].WDSession = sid
		} else if s != nil {
			cards[i].WDSession = s.ByAgent[cards[i].ID]
		}
	}
}
