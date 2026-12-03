// Package attention: the agent-attention state file (attention.json, written
// by the agent hooks — docs/agent-attention.md) as the host reads it: live
// entries by session id and the archived recent[] rows.
package attention

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

type Entry struct {
	SessionID      string `json:"session_id"`
	TmuxSocket     string `json:"tmux_socket"`
	TmuxSession    string `json:"tmux_session"`
	TmuxPane       string `json:"tmux_pane"`
	Status         string `json:"status"`
	WaitingKind    string `json:"waiting_kind"`
	Reason         string `json:"reason"`
	GitBranch      string `json:"git_branch"`
	TS             int64  `json:"ts"`
	LastUserPrompt string `json:"last_user_prompt"`
	AgentName      string `json:"agent_name"`
	WindowName     string `json:"tmux_window_name"`
	// running_kind=background: the turn ended but harness background tasks
	// (bg.tasks) are still alive — the TUI takes input (agent-attention.md
	// "Background running substate").
	RunningKind    string `json:"running_kind"`
	RestartPending bool   `json:"restart_pending"`
	// when this turn began / the compaction started (ms; emit.sh +
	// attention-state-lib.sh): the phone counts elapsed time from them
	// set on a session listed in place of an archived one whose pane was
	// cleared (/new, /clear): the id it replaced (liveSessions)
	ReplacedFrom string `json:"-"`
	// set on a session listed from recent[]: the archived row it came from
	// (session id + archived_ts), which is how the desk's sessions/focus
	// finds it (sessionFocus)
	ArchivedID       string `json:"-"`
	ArchivedTS       int64  `json:"-"`
	ArchivedOrderAt  int64  `json:"-"`
	RecoveredFromPin bool   `json:"-"`
	TurnStarted      int64  `json:"turn_started"`
	CompactStarted   int64  `json:"compact_started"`
	Bg               struct {
		Tasks []BgTask `json:"tasks"`
	} `json:"bg"`
}

type BgTask struct {
	ID      string `json:"id"`
	Type    string `json:"type"`
	Summary string `json:"summary"`
}

// Busy: the agent is mid-turn (not just waiting on background tasks).
func (e Entry) Busy() bool {
	return e.Status == "running" && e.RunningKind != "background"
}

type Recent struct {
	Entry
	LastStatus string `json:"last_status"`
	LiveTS     int64  `json:"live_ts"`
	ArchivedTS int64  `json:"archived_ts"`
	// set by the SessionStart clear hook (/new, /clear): the session that
	// took this pane over (agent-attention/turn-lib.sh attention_mark_cleared)
	ClearedTo string `json:"cleared_to"`
}

func File() string {
	if p := os.Getenv("WEZDECK_ATTENTION_FILE"); p != "" {
		return p
	}
	return defaultFile()
}

// ScriptEnv: env for a child that writes attention.json through the shell lib
// (attention-state-lib.sh, attention-jump.sh), so it writes the file File()
// reads. Left alone, the shell finds the file itself through Windows interop,
// which the systemd host services lack: once its 24 h path cache expired it
// fell back to the WSL-local file, and every web "mark read" answered ok
// while the live entry stayed done (2026-12-03). A test fixture also gets its
// own lock; the live file keeps the WSL lock the hooks share.
func ScriptEnv(env []string) []string {
	if p := os.Getenv("WEZDECK_ATTENTION_FILE"); p != "" {
		return append(env, "WEZDECK_ATTENTION_STATE_PATH="+p, "WEZTERM_ATTENTION_LOCK_FILE="+p+".lock")
	}
	return append(env, "WEZDECK_ATTENTION_STATE_PATH="+defaultFile())
}

const pathCacheTTL = 60 * time.Second

var (
	pathMu      sync.Mutex
	pathCached  string
	pathChecked time.Time
	globFunc    = filepath.Glob
)

func defaultFile() string {
	pathMu.Lock()
	if pathCached != "" && time.Since(pathChecked) < pathCacheTTL {
		p := pathCached
		pathMu.Unlock()
		return p
	}
	pathMu.Unlock()

	resolved := ""
	if matches, _ := globFunc("/mnt/c/Users/*/AppData/Local/wezterm-runtime/state/agent-attention/attention.json"); len(matches) > 0 {
		resolved = matches[0]
	} else {
		home, _ := os.UserHomeDir()
		resolved = filepath.Join(home, ".local/state/wezterm-runtime/state/agent-attention/attention.json")
	}

	pathMu.Lock()
	pathCached = resolved
	pathChecked = time.Now()
	pathMu.Unlock()
	return resolved
}

func Read() (map[string]Entry, []Recent, error) {
	data, err := os.ReadFile(File())
	if err != nil {
		return nil, nil, err
	}
	var doc struct {
		Entries map[string]Entry `json:"entries"`
		Recent  []Recent         `json:"recent"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, nil, err
	}
	return doc.Entries, doc.Recent, nil
}

var SessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)
