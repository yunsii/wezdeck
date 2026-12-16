package main

import (
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// sessionCard is the host's flat session-list contract. The web groups these
// cards by repo and worktree, then orders groups by OrderAt.
type sessionCard struct {
	Tags     []string `json:"tags,omitempty"`
	FollowUp string   `json:"follow_up,omitempty"`
	ID       string   `json:"id"`
	// WezDeck session id (docs/session-identity.md); shadow field until the
	// Web keys on it.
	WDSession string `json:"wd_session,omitempty"`
	// permission the pane's agent launched with; recorded on the chat
	// (sessions.json) so any later resume of it keeps that mode
	Permission string `json:"-"`
	// the agent runs an older program than the installed one (agent_upgrade.go)
	Upgrade             *agentUpgrade      `json:"upgrade,omitempty"`
	Agent               string             `json:"agent"`
	Name                string             `json:"name"`
	Title               string             `json:"title,omitempty"`
	Window              string             `json:"window"`
	Cwd                 string             `json:"cwd"`
	Branch              string             `json:"branch"`
	Status              string             `json:"status"`
	TurnFailed          bool               `json:"turn_failed,omitempty"`
	WaitingKind         string             `json:"waiting_kind,omitempty"`
	LastPrompt          string             `json:"last_prompt"`
	TS                  int64              `json:"ts"`
	TimeSource          string             `json:"time_source"`
	OrderAt             int64              `json:"order_at"`
	OrderSource         string             `json:"order_source"`
	Transcript          bool               `json:"transcript"`
	DeskIdleS           int64              `json:"desk_idle_s"`
	RunningKind         string             `json:"running_kind,omitempty"`
	RestartPending      bool               `json:"restart_pending,omitempty"`
	Background          []attention.BgTask `json:"background"`
	Repo                string             `json:"repo,omitempty"`
	RepoLabel           string             `json:"repo_label,omitempty"`
	RepoRoot            string             `json:"repo_root,omitempty"`
	Worktree            string             `json:"worktree,omitempty"`
	WorktreeDescription string             `json:"worktree_description,omitempty"`
	TmuxSession         string             `json:"tmux_session,omitempty"`
	TmuxPane            string             `json:"tmux_pane,omitempty"`
	PaneIndex           int                `json:"pane_index,omitempty"`
	PaneRole            string             `json:"pane_role,omitempty"`
	Visited             int64              `json:"visited,omitempty"`
	AgentProfile        string             `json:"agent_profile,omitempty"`
	// Backend: the gateway host the agent talks to when its launcher profile
	// does not name it (codex_backend.go); empty for the official endpoint
	Backend  string `json:"backend,omitempty"`
	Detached bool   `json:"detached,omitempty"`
	TicketID string `json:"ticket_id,omitempty"`
	// Inbox: the row's 收件箱 state (session_inbox.go)
	Inbox *inboxCard `json:"inbox,omitempty"`
	// Activity: a running agent's newest step (remote_session_activity.go)
	Activity *sessionActivity `json:"activity,omitempty"`
	// SpawnGroup: the group a conversation was split into (session_spawn_web.go);
	// SpawnOrder: 0 the leading session, then its tasks in plan order
	SpawnGroup string `json:"spawn_group,omitempty"`
	SpawnOrder int    `json:"spawn_order,omitempty"`
}

func sessionOrderAt(e attention.Entry, fallback int64) int64 {
	if e.ArchivedOrderAt > 0 {
		return e.ArchivedOrderAt
	}
	if (e.Status == "running" || e.Status == "waiting") && e.TurnStarted > 0 {
		return e.TurnStarted
	}
	if turnDone(e) && e.TS > 0 {
		return e.TS
	}
	return fallback
}

func sessionOrderSource(e attention.Entry, fallbackSource string) string {
	if e.ArchivedOrderAt > 0 {
		return "archived_live"
	}
	if (e.Status == "running" || e.Status == "waiting") && e.TurnStarted > 0 {
		return "turn_started"
	}
	if turnDone(e) && e.TS > 0 {
		return "completion"
	}
	return fallbackSource
}

func sessionFallbackTime(attentionAt, windowAt int64) (int64, string) {
	if attentionAt > 0 || windowAt <= 0 {
		return attentionAt, "attention"
	}
	return windowAt, "window_activity"
}
