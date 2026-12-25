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
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// 2: a session is named after its first chat (rekeySessionsByFirstChat).
const sessionStoreVersion = 2

type wdPane struct {
	Socket      string `json:"socket,omitempty"`
	TmuxSession string `json:"tmux_session,omitempty"`
	Pane        string `json:"pane,omitempty"`
}

type wdChat struct {
	AgentID string `json:"agent_id"`
	Family  string `json:"family,omitempty"`
	// Permission the chat's agent first ran with (auto | full-access | base);
	// agent-launcher.sh resumes the chat with it, whatever the defaults now say.
	// PermissionAt records an explicit in-session switch via session.restart.
	Permission   string `json:"permission,omitempty"`
	PermissionAt int64  `json:"permission_at,omitempty"`
	StartedAt    int64  `json:"started_at"`
	Reason       string `json:"reason"`
}

type wdSession struct {
	ID         string   `json:"id"`
	CreatedAt  int64    `json:"created_at"`
	ArchivedAt int64    `json:"archived_at,omitempty"`
	Worktree   string   `json:"worktree,omitempty"`
	Pane       wdPane   `json:"pane"`
	Chats      []wdChat `json:"chats"`
	// Current: the chat its pane runs when that is not the newest (an
	// earlier chat resumed with /resume); empty means the newest.
	Current string `json:"current,omitempty"`
	// Saved state (formerly session-pins.json and session-annotations.json).
	// Kept keeps an archived session listed; PinnedAt is a pin from before
	// pinning was removed (2026-12-03), read only for that same purpose.
	PinnedAt int64    `json:"pinned_at,omitempty"`
	Kept     bool     `json:"kept,omitempty"`
	Tags     []string `json:"tags,omitempty"`
	FollowUp string   `json:"follow_up,omitempty"`
	// 收件箱 record (session_inbox.go)
	Inbox *wdInbox `json:"inbox,omitempty"`
}

func (s *wdSession) chat(agentID string) *wdChat {
	for i := range s.Chats {
		if s.Chats[i].AgentID == agentID {
			return &s.Chats[i]
		}
	}
	return nil
}

func (s *wdSession) current() *wdChat {
	if len(s.Chats) == 0 {
		return nil
	}
	if s.Current != "" {
		for i := range s.Chats {
			if s.Chats[i].AgentID == s.Current {
				return &s.Chats[i]
			}
		}
	}
	return &s.Chats[len(s.Chats)-1]
}

// makeCurrent marks agentID as the chat the session's pane runs.
func (s *wdSession) makeCurrent(agentID string) {
	s.Current = ""
	if n := len(s.Chats); n > 0 && s.Chats[n-1].AgentID != agentID {
		s.Current = agentID
	}
}

type sessionStore struct {
	Version  int                   `json:"version"`
	Sessions map[string]*wdSession `json:"sessions"`
	// agent session id → WezDeck session id
	ByAgent map[string]string `json:"by_agent"`
	// pins and annotations imported from the legacy files (left in place
	// for a rollback)
	LegacyImported bool `json:"legacy_imported,omitempty"`
	// user tag → colour (session_annotations.go sessionTagColors); shared
	// by every session carrying the tag
	TagColors map[string]string `json:"tag_colors,omitempty"`
	// user tags whose sessions also show in the web 收件箱's 待跟进 group
	// (session.tag.manage action=inbox)
	InboxTags []string `json:"inbox_tags,omitempty"`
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

// newWDSessionID names a session after its first chat, so a session with a
// single chat keeps the id, URL and draft key it always had; only a /new,
// /clear or restart shows the difference (the URL stays). A random id covers
// an unusable or already taken name.
func newWDSessionID(s *sessionStore, firstChat string) string {
	if firstChat != "" && attention.SessionIDPattern.MatchString(firstChat) && s.Sessions[firstChat] == nil {
		return firstChat
	}
	var b [6]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("s_%011x%s", time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}

// rekeySessionsByFirstChat renames version-1 sessions (random ids, never
// used by the Web) after their first chat.
func rekeySessionsByFirstChat(s *sessionStore) {
	ids := make([]string, 0, len(s.Sessions))
	for id := range s.Sessions {
		if strings.HasPrefix(id, "s_") {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	for _, id := range ids {
		ws := s.Sessions[id]
		if len(ws.Chats) == 0 || ws.Chats[0].AgentID == id {
			continue
		}
		next := ws.Chats[0].AgentID
		if s.Sessions[next] != nil || !attention.SessionIDPattern.MatchString(next) {
			continue
		}
		delete(s.Sessions, id)
		ws.ID = next
		s.Sessions[next] = ws
		for _, c := range ws.Chats {
			s.ByAgent[c.AgentID] = next
		}
	}
}

// chatObservation: one live chat the list saw in a pane.
type chatObservation struct {
	AgentID    string
	Family     string
	Prev       string // agent id this one replaced in the pane (ReplacedFrom)
	Pane       wdPane
	Worktree   string
	Permission string
}

type bindOutcome struct {
	Session string
	Outcome string // created | appended | renamed | rebound | resumed
	Reason  string
	From    string // renamed: the pending id it replaced
}

// bindChat is the single binding rule (docs/session-identity.md#binding-rule).
// It mutates s and reports what changed; "" Outcome means already bound.
func bindChat(s *sessionStore, o chatObservation, now int64) bindOutcome {
	return bindChatLive(s, o, now, nil)
}

// bindChatLive is bindChat knowing which chats this poll saw running: a
// session whose current chat still runs (another pane kept it) is occupied,
// so a new chat there starts its own session — one session, one live chat.
func bindChatLive(s *sessionStore, o chatObservation, now int64, live map[string]bool) bindOutcome {
	if sid, ok := s.ByAgent[o.AgentID]; ok {
		if ws := s.Sessions[sid]; ws != nil {
			if o.Pane.Pane != "" && paneMoved(ws.Pane, o.Pane) {
				claimPane(s, ws, o.Pane)
				ws.makeCurrent(o.AgentID)
				return bindOutcome{Session: sid, Outcome: "rebound", Reason: "pane_moved"}
			}
			// An earlier chat live again in the pane (/resume): it is current.
			if o.Pane.Pane != "" {
				if cur := ws.current(); cur != nil && cur.AgentID != o.AgentID {
					ws.makeCurrent(o.AgentID)
					return bindOutcome{Session: sid, Outcome: "resumed", Reason: "chat_live"}
				}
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
		cur := ws.current()
		resolving := cur != nil && isPendingSessionID(cur.AgentID) && !isPendingSessionID(o.AgentID)
		if !resolving && cur != nil && cur.AgentID != o.AgentID && live[cur.AgentID] {
			target = ""
		}
	}
	if ws := s.Sessions[target]; ws != nil {
		if o.Pane.Pane != "" {
			claimPane(s, ws, o.Pane)
		}
		if cur := ws.current(); cur != nil && isPendingSessionID(cur.AgentID) && !isPendingSessionID(o.AgentID) {
			pendingID := cur.AgentID
			delete(s.ByAgent, cur.AgentID)
			if ws.Current == cur.AgentID {
				ws.Current = o.AgentID
			}
			cur.AgentID = o.AgentID
			if o.Family != "" {
				cur.Family = o.Family
			}
			s.ByAgent[o.AgentID] = ws.ID
			return bindOutcome{Session: ws.ID, Outcome: "renamed", Reason: "pending_resolved", From: pendingID}
		}
		reason := "new_chat"
		if cur := ws.current(); cur != nil && o.Family != "" && cur.Family != "" && cur.Family != o.Family {
			reason = "switch"
		} else if o.Prev != "" {
			reason = "clear"
		}
		ws.Chats = append(ws.Chats, wdChat{AgentID: o.AgentID, Family: o.Family, StartedAt: now, Reason: reason})
		ws.Current = ""
		s.ByAgent[o.AgentID] = ws.ID
		return bindOutcome{Session: ws.ID, Outcome: "appended", Reason: reason}
	}
	ws := &wdSession{ID: newWDSessionID(s, o.AgentID), CreatedAt: now, Worktree: o.Worktree, Pane: o.Pane,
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
// time: each cleared_to chain becomes one session.
func migrateSessionStore(recent []attention.Recent, now int64) *sessionStore {
	s := newSessionStore()
	chain := append([]attention.Recent(nil), recent...)
	sort.SliceStable(chain, func(i, j int) bool { return chain[i].ArchivedTS < chain[j].ArchivedTS })
	for _, r := range chain {
		if r.SessionID == "" || isPendingSessionID(r.SessionID) || !attention.SessionIDPattern.MatchString(r.SessionID) {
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
		if next != "" && next != r.SessionID && !isPendingSessionID(next) && attention.SessionIDPattern.MatchString(next) {
			if _, ok := s.ByAgent[next]; !ok {
				bindChat(s, chatObservation{AgentID: next, Prev: r.SessionID, Pane: pane}, at)
			}
		}
	}
	return s
}

// sessionForAgent returns the session holding a chat, creating an archived
// one for an agent id seen only in saved state (a pinned transcript whose
// pane is gone).
func sessionForAgent(s *sessionStore, agentID string, now int64) *wdSession {
	if ws := s.Sessions[s.ByAgent[agentID]]; ws != nil {
		return ws
	}
	res := bindChat(s, chatObservation{AgentID: agentID}, now)
	ws := s.Sessions[res.Session]
	ws.ArchivedAt = now
	return ws
}

// importLegacySaved folds session-pins.json and session-annotations.json in
// once, onto the session holding each id.
func importLegacySaved(s *sessionStore, now int64) {
	if s.LegacyImported {
		return
	}
	pins, err := readSessionPins(sessionPinsPath())
	if err != nil {
		hostlog.Logf("session_store", "outcome=legacy_pins_unreadable err=%q", err)
		pins = nil
	}
	annotations, err := readSessionAnnotations(sessionAnnotationsPath())
	if err != nil {
		hostlog.Logf("session_store", "outcome=legacy_annotations_unreadable err=%q", err)
		annotations = nil
	}
	for id, at := range pins {
		if !attention.SessionIDPattern.MatchString(id) {
			continue
		}
		ws := sessionForAgent(s, id, now)
		ws.Kept = true
		ws.PinnedAt = max(ws.PinnedAt, at)
	}
	for id, a := range annotations {
		if !attention.SessionIDPattern.MatchString(id) || (len(a.Tags) == 0 && a.FollowUp == "") {
			continue
		}
		ws := sessionForAgent(s, id, now)
		if len(ws.Tags) == 0 {
			ws.Tags = a.Tags
		}
		if ws.FollowUp == "" {
			ws.FollowUp = a.FollowUp
		}
	}
	s.LegacyImported = true
	hostlog.Logf("session_store", "outcome=legacy_imported pins=%d annotations=%d", len(pins), len(annotations))
}

// loadSessionStoreLocked reads the store under its lock, migrating from
// attention and importing legacy saved state the first time. changed reports
// whether the caller must save.
func loadSessionStoreLocked(path string, recent func() []attention.Recent, now int64) (*sessionStore, bool) {
	s, existed, err := readSessionStore(path)
	changed := false
	switch {
	case err != nil:
		hostlog.Logf("session_store", "outcome=rebuilt err=%q", err)
		s, changed = migrateSessionStore(recent(), now), true
	case !existed:
		s, changed = migrateSessionStore(recent(), now), true
		hostlog.Logf("session_store", "outcome=migrated sessions=%d chats=%d", len(s.Sessions), len(s.ByAgent))
	}
	if !s.LegacyImported {
		importLegacySaved(s, now)
		changed = true
	}
	if s.Version < sessionStoreVersion {
		rekeySessionsByFirstChat(s)
		s.Version = sessionStoreVersion
		changed = true
		hostlog.Logf("session_store", "outcome=rekeyed sessions=%d", len(s.Sessions))
	}
	return s, changed
}

func attentionRecent() []attention.Recent {
	_, recent, _ := attention.Read()
	return recent
}

// updateSessionStore applies one locked read-modify-write.
func updateSessionStore(mutate func(s *sessionStore, now int64) bool) (*sessionStore, error) {
	path := sessionStorePath()
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return nil, err
	}
	defer unlock()
	now := time.Now().UnixMilli()
	s, changed := loadSessionStoreLocked(path, attentionRecent, now)
	if mutate(s, now) {
		changed = true
	}
	if changed {
		if err := saveSessionStore(path, s); err != nil {
			return s, err
		}
	}
	return s, nil
}

// bindLiveChats binds what the list saw and returns the store after it.
// The common poll changes nothing and takes no lock.
func bindLiveChats(obs []chatObservation) *sessionStore {
	path := sessionStorePath()
	if s, ok := cachedSessionStore(path); ok && s.LegacyImported && s.Version >= sessionStoreVersion && allBound(s, obs) {
		return s
	}
	var moves []chatMove
	s, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		changed := false
		live := make(map[string]bool, len(obs))
		for _, o := range obs {
			if o.Pane.Pane != "" {
				live[o.AgentID] = true
			}
		}
		for _, o := range obs {
			res := bindChatLive(s, o, now, live)
			if move, ok := chatMoveFor(s, res, o.AgentID); ok {
				moves = append(moves, move)
			}
			if recordChatPermission(s, o) {
				changed = true
				hostlog.Logf("session_bind", "outcome=permission chat=%s permission=%s", o.AgentID, o.Permission)
			}
			if res.Outcome != "" {
				changed = true
				hostlog.Logf("session_bind", "outcome=%s session=%s chat=%s prev=%s family=%s reason=%s pane=%s",
					res.Outcome, res.Session, o.AgentID, o.Prev, o.Family, res.Reason, o.Pane.Pane)
			}
		}
		if splitLiveCollisions(s, obs, now) {
			changed = true
		}
		return changed
	})
	if err != nil {
		hostlog.Logf("session_store", "outcome=bind_failed err=%q", err)
	}
	for _, move := range moves {
		carryDeferredToChat(move)
	}
	if s == nil {
		s = newSessionStore()
	}
	return s
}

// chatMove: a session's current chat changed; queued messages written to
// its other chats now belong to the new one (docs/session-identity.md).
type chatMove struct {
	Session string
	To      string
	From    map[string]bool
}

func chatMoveFor(s *sessionStore, res bindOutcome, agentID string) (chatMove, bool) {
	switch res.Outcome {
	case "appended", "renamed", "resumed":
	default:
		return chatMove{}, false
	}
	ws := s.Sessions[res.Session]
	if ws == nil {
		return chatMove{}, false
	}
	from := map[string]bool{}
	for _, c := range ws.Chats {
		if c.AgentID != agentID {
			from[c.AgentID] = true
		}
	}
	if res.From != "" {
		from[res.From] = true
	}
	return chatMove{Session: res.Session, To: agentID, From: from}, len(from) > 0
}

// sessionChatSet: every chat of the session holding id (the id alone when
// it belongs to none), for reads that span a session's history.
func sessionChatSet(id string) map[string]bool {
	out := map[string]bool{id: true}
	s := currentSessionStore()
	if ws := s.Sessions[s.ByAgent[id]]; ws != nil {
		for _, c := range ws.Chats {
			out[c.AgentID] = true
		}
	}
	return out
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
		if cur := ws.current(); o.Pane.Pane != "" && (cur == nil || cur.AgentID != o.AgentID) {
			return false
		}
		if c := ws.chat(o.AgentID); o.Permission != "" && (c == nil || c.Permission == "") {
			return false
		}
	}
	return true
}

// recordChatPermission keeps the first permission seen for a chat: a later
// resume under other defaults must not rewrite what the chat started with.
func recordChatPermission(s *sessionStore, o chatObservation) bool {
	if o.Permission == "" {
		return false
	}
	ws := s.Sessions[s.ByAgent[o.AgentID]]
	if ws == nil {
		return false
	}
	c := ws.chat(o.AgentID)
	if c == nil || c.Permission != "" {
		return false
	}
	c.Permission = o.Permission
	return true
}

// bindListedChats binds each card that runs in a pane and returns the store.
// Saved-history rows (no pane, no entry) are looked up only; migration and
// the legacy import already gave them a session.
func bindListedChats(cards []sessionCard, entries map[string]attention.Entry) *sessionStore {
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
		if pane == "" || seen[c.ID] || !attention.SessionIDPattern.MatchString(c.ID) {
			continue
		}
		seen[c.ID] = true
		family := c.Agent
		if family == "agent" {
			family = ""
		}
		obs = append(obs, chatObservation{AgentID: c.ID, Family: family, Prev: e.ReplacedFrom,
			Pane: wdPane{Socket: e.TmuxSocket, TmuxSession: c.TmuxSession, Pane: pane}, Worktree: c.Worktree,
			Permission: c.Permission})
	}
	return bindLiveChats(obs)
}

// storePins / storeAnnotations: saved state keyed by each session's current
// chat (storePins: the sessions kept listed — Kept, or an old pin)
// chat, the id the Web still uses until it switches to session ids. Earlier
// chats are history inside the session, never rows of their own.
func storePins(s *sessionStore) map[string]int64 {
	out := map[string]int64{}
	for _, ws := range s.Sessions {
		if cur := ws.current(); cur != nil && (ws.Kept || ws.PinnedAt > 0) {
			out[cur.AgentID] = ws.PinnedAt
		}
	}
	return out
}

func storeAnnotations(s *sessionStore) map[string]sessionAnnotation {
	out := map[string]sessionAnnotation{}
	for _, ws := range s.Sessions {
		if cur := ws.current(); cur != nil && (len(ws.Tags) > 0 || ws.FollowUp != "") {
			out[cur.AgentID] = sessionAnnotation{Tags: ws.Tags, FollowUp: ws.FollowUp}
		}
	}
	return out
}

func currentSessionStore() *sessionStore {
	if s, ok := cachedSessionStore(sessionStorePath()); ok && s.LegacyImported && s.Version >= sessionStoreVersion {
		return s
	}
	s, err := updateSessionStore(func(*sessionStore, int64) bool { return false })
	if err != nil || s == nil {
		hostlog.Logf("session_store", "outcome=read_failed err=%q", err)
		return newSessionStore()
	}
	return s
}

func fillWDSessions(cards []sessionCard, s *sessionStore) {
	for i := range cards {
		cards[i].WDSession = s.ByAgent[cards[i].ID]
	}
}

// resolveWDSessionArgs lets every RPC name a WezDeck session where it names
// an agent session id: a top-level id / session_id / session that is a
// session becomes its current chat, or `chat` when that chat belongs to the
// session (reading an earlier chat). A session is named after its first
// chat, so that id means the session, never only its first chat.
func resolveWDSessionArgs(args json.RawMessage) json.RawMessage {
	if len(args) == 0 || args[0] != '{' {
		return args
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(args, &m) != nil {
		return args
	}
	var s *sessionStore
	var chat string
	_ = json.Unmarshal(m["chat"], &chat)
	changed := false
	for _, k := range []string{"id", "session_id", "session"} {
		var v string
		if json.Unmarshal(m[k], &v) != nil || v == "" {
			continue
		}
		if s == nil {
			s = currentSessionStore()
		}
		ws := s.Sessions[v]
		if ws == nil || ws.current() == nil {
			continue
		}
		target := ws.current().AgentID
		if chat != "" && s.ByAgent[chat] == v {
			target = chat
		}
		if target == v {
			continue
		}
		m[k], _ = json.Marshal(target)
		changed = true
	}
	if !changed {
		return args
	}
	out, err := json.Marshal(m)
	if err != nil {
		return args
	}
	return out
}

// sessionChatsReply: the session and its chats for a detail reply.
func sessionChatsReply(agentID string) (string, []map[string]any) {
	s := currentSessionStore()
	ws := s.Sessions[s.ByAgent[agentID]]
	if ws == nil {
		return "", nil
	}
	cur := ws.current()
	chats := make([]map[string]any, 0, len(ws.Chats))
	for _, c := range ws.Chats {
		chats = append(chats, map[string]any{"id": c.AgentID, "agent": c.Family, "started_at": c.StartedAt,
			"reason": c.Reason, "current": cur != nil && c.AgentID == cur.AgentID})
	}
	return ws.ID, chats
}

// isEarlierChat: agentID is a chat of a session but not its current one.
func isEarlierChat(agentID string) bool {
	s := currentSessionStore()
	ws := s.Sessions[s.ByAgent[agentID]]
	return ws != nil && ws.current() != nil && ws.current().AgentID != agentID
}

func staleChatError(err error) bool {
	msg := err.Error()
	return strings.Contains(msg, "session not found") || strings.Contains(msg, "pane is gone") ||
		strings.Contains(msg, "no longer in the list")
}

// sessionIDInArgs: the WezDeck session a request names, if any.
func sessionIDInArgs(args json.RawMessage) string {
	var m map[string]json.RawMessage
	if len(args) == 0 || args[0] != '{' || json.Unmarshal(args, &m) != nil {
		return ""
	}
	s := currentSessionStore()
	for _, k := range []string{"id", "session_id", "session"} {
		var v string
		if json.Unmarshal(m[k], &v) == nil && s.Sessions[v] != nil {
			return v
		}
	}
	return ""
}

// rebindSessionFromPane binds the chat now live in the session's pane.
func rebindSessionFromPane(sid string) bool {
	s := currentSessionStore()
	ws := s.Sessions[sid]
	if ws == nil || ws.Pane.Pane == "" {
		return false
	}
	entries, err := liveSessions()
	if err != nil {
		return false
	}
	cur := ws.current()
	for id, e := range entries {
		if e.TmuxPane != ws.Pane.Pane || e.TmuxSocket != ws.Pane.Socket || (cur != nil && id == cur.AgentID) {
			continue
		}
		// a %N id tmux reused in another tmux session is not this pane
		if e.TmuxSession != "" && ws.Pane.TmuxSession != "" && e.TmuxSession != ws.Pane.TmuxSession {
			continue
		}
		prev := e.ReplacedFrom
		if prev == "" && cur != nil {
			prev = cur.AgentID
		}
		bindLiveChats([]chatObservation{{AgentID: id, Prev: prev, Pane: ws.Pane}})
		hostlog.Logf("session_bind", "outcome=refreshed session=%s chat=%s", sid, id)
		return true
	}
	return false
}

// splitLiveCollisions keeps one live chat per session. Chats chained before
// anything was known to run (the first-run migration follows cleared_to) can
// both be running in different panes; the earliest stays, each later one
// becomes a session of its own on its pane.
func splitLiveCollisions(s *sessionStore, obs []chatObservation, now int64) bool {
	paneOf := map[string]wdPane{}
	for _, o := range obs {
		if o.Pane.Pane != "" {
			paneOf[o.AgentID] = o.Pane
		}
	}
	changed := false
	ids := make([]string, 0, len(s.Sessions))
	for id := range s.Sessions {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		ws := s.Sessions[id]
		kept, moved, liveSeen := ws.Chats[:0:0], []wdChat{}, false
		for _, c := range ws.Chats {
			if _, running := paneOf[c.AgentID]; running {
				if liveSeen {
					moved = append(moved, c)
					continue
				}
				liveSeen = true
			}
			kept = append(kept, c)
		}
		if len(moved) == 0 {
			continue
		}
		ws.Chats = kept
		for _, c := range moved {
			if ws.Current == c.AgentID {
				ws.Current = ""
			}
			c.Reason = "split"
			split := &wdSession{ID: newWDSessionID(s, c.AgentID), CreatedAt: now, Worktree: ws.Worktree, Chats: []wdChat{c}}
			s.Sessions[split.ID] = split
			s.ByAgent[c.AgentID] = split.ID
			claimPane(s, split, paneOf[c.AgentID])
			hostlog.Logf("session_bind", "outcome=split session=%s from=%s chat=%s pane=%s", split.ID, ws.ID, c.AgentID, paneOf[c.AgentID].Pane)
		}
		changed = true
	}
	return changed
}
