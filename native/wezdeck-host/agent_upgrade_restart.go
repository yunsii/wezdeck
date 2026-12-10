package main

// Automatic upgrade restart (docs/session-identity.md, phase 2): the Web no
// longer offers 重启会话 / 新进程; the relay resumes an idle session whose
// agent runs an older program than the one installed. One session at a
// time, only when nobody is using it. A failed session shows the error on its
// row and is skipped; only a streak of failures across sessions (something
// systemic) holds the whole rollout for an hour.

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

const (
	upgradeIdleFor      = 10 * time.Minute
	upgradeFailureHold  = time.Hour
	upgradeDefaultEvery = time.Minute
	// one session stuck at a dialog must not stall the other 20 behind it
	// (2026-12-03..11: two mislabeled sessions failed daily and each failure
	// held every other session for an hour)
	upgradeFailureStreak = 3
)

var upgrader = struct {
	sync.Mutex
	failedAt time.Time         // start of the rollout hold, zero when none
	streak   int               // failures since the last success
	failed   map[string]string // session id → error shown on its row
}{failed: map[string]string{}}

// upgradeFailure: the error of the last failed upgrade restart of a session.
func upgradeFailure(id string) string {
	upgrader.Lock()
	defer upgrader.Unlock()
	return upgrader.failed[id]
}

// cardUpgrade: a live card's upgrade state, with a failed restart's error.
func cardUpgrade(id string, pid int, family string) *agentUpgrade {
	if pid <= 0 {
		return nil
	}
	up := paneAgentUpgrade(id, pid, family)
	if up == nil {
		return nil
	}
	shown := *up // the cache's copy stays clean
	shown.Failed = upgradeFailure(id)
	return &shown
}

// upgradeIdle: a card nobody is using — no turn, prompt, background task,
// pending startup, unsent message, desk typing, or activity for a while.
func upgradeIdle(c sessionCard, now time.Time, busy func(id string) bool) bool {
	if c.Upgrade == nil || c.Upgrade.Failed != "" || c.TmuxPane == "" || c.RestartPending {
		return false
	}
	if c.Status != "idle" && c.Status != "done" {
		return false
	}
	if c.WaitingKind != "" || c.RunningKind != "" || len(c.Background) > 0 {
		return false
	}
	last := max(c.OrderAt, c.TS)
	if last > 0 && now.Sub(time.UnixMilli(last)) < upgradeIdleFor {
		return false
	}
	if c.DeskIdleS >= 0 && time.Duration(c.DeskIdleS)*time.Second < upgradeIdleFor {
		return false
	}
	return busy == nil || !busy(c.ID)
}

// sessionHasPendingWork: messages the restart would cut off.
func sessionHasPendingWork(id string) bool {
	for _, rec := range readOutboxCached().Items {
		if rec.SessionID == id && isUnsettledOutboxStatus(rec.Status) {
			return true
		}
	}
	return len(openDeferredForSession(id)) > 0
}

// upgradeOneIdleSession restarts (resume) the longest-idle candidate.
func upgradeOneIdleSession(now time.Time, list func() ([]sessionCard, error), restart func(id string) (string, error)) {
	upgrader.Lock()
	holding := !upgrader.failedAt.IsZero() && now.Sub(upgrader.failedAt) < upgradeFailureHold
	upgrader.Unlock()
	if holding {
		return
	}
	cards, err := list()
	if err != nil {
		return
	}
	var candidates []sessionCard
	for _, c := range cards {
		if upgradeFailure(c.ID) != "" {
			continue
		}
		if upgradeIdle(c, now, sessionHasPendingWork) {
			candidates = append(candidates, c)
		}
	}
	if len(candidates) == 0 {
		return
	}
	sort.Slice(candidates, func(i, j int) bool {
		return max(candidates[i].OrderAt, candidates[i].TS) < max(candidates[j].OrderAt, candidates[j].TS)
	})
	c := candidates[0]
	started := time.Now()
	perm, err := restart(c.ID)
	ms := time.Since(started).Milliseconds()
	if err != nil {
		upgrader.Lock()
		upgrader.failed[c.ID] = strutil.Clip(err.Error(), 200)
		upgrader.streak++
		streak := upgrader.streak
		if streak >= upgradeFailureStreak {
			upgrader.failedAt, upgrader.streak = now, 0
		}
		upgrader.Unlock()
		hostlog.Logf("agent_upgrade", "outcome=restart_failed session=%s family=%s running=%s installed=%s permission=%s ms=%d streak=%d hold=%t err=%q",
			c.ID, c.Agent, c.Upgrade.Running, c.Upgrade.Installed, perm, ms, streak, streak >= upgradeFailureStreak, strutil.Clip(err.Error(), 200))
		return
	}
	upgrader.Lock()
	upgrader.streak = 0
	upgrader.Unlock()
	if c.Upgrade.Reason == "otel" {
		markOTelRestart(c.ID)
	}
	hostlog.Logf("agent_upgrade", "outcome=restarted session=%s family=%s running=%s installed=%s reason=%s permission=%s ms=%d candidates=%d",
		c.ID, c.Agent, c.Upgrade.Running, c.Upgrade.Installed, c.Upgrade.Reason, perm, ms, len(candidates))
}

// permissionOfMode maps a transcript's recorded mode onto a launch
// permission; "" for modes a launch cannot pick (plan, default, …).
func permissionOfMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "auto":
		return "auto"
	case "full-access", "bypasspermissions":
		return "full-access"
	}
	return ""
}

// upgradeKeepPermission: the permission the conversation actually ran with.
// The transcript records it on every turn; an explicit switch from the Web
// newer than the last turn wins. The pane's launch record and the chat's
// first-seen permission can be wrong (a 2026-12-01 bug relaunched auto
// Claude sessions full-access, and that record then fed every later
// restart), so they are only the fallback: "" keeps session-restart.sh's
// pane lookup.
func upgradeKeepPermission(id string) (perm, source string) {
	chatPerm, chatAt := sessionChatPermission(id)
	var mode string
	var modeAt int64
	if path, agent := findTranscript(id); path != "" {
		if t, err := loadTranscript(path, agent); err == nil {
			transcriptsMu.Lock()
			mode, modeAt = t.mode, t.modeAt
			transcriptsMu.Unlock()
		}
	}
	switched := permissionOfMode(chatPerm)
	if switched != "" && chatAt > 0 && chatAt >= modeAt {
		return switched, "switch"
	}
	if p := permissionOfMode(mode); p != "" {
		return p, "transcript"
	}
	return "", "pane"
}

func runAgentUpgrader(ctx context.Context) {
	if os.Getenv("WEZDECK_AGENT_UPGRADE") == "0" {
		hostlog.Logf("agent_upgrade", "outcome=disabled")
		return
	}
	every := upgradeDefaultEvery
	if s, err := strconv.Atoi(os.Getenv("WEZDECK_AGENT_UPGRADE_INTERVAL_S")); err == nil && s >= 10 {
		every = time.Duration(s) * time.Second
	}
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	list := func() ([]sessionCard, error) {
		res, err := listSessions()
		if err != nil {
			return nil, err
		}
		return res.(map[string]any)["sessions"].([]sessionCard), nil
	}
	restart := func(id string) (string, error) {
		e, err := guardSession(id)
		if err != nil {
			return "", err
		}
		perm, source := upgradeKeepPermission(id)
		label := source
		if perm != "" {
			label = perm + "/" + source
			// correct a wrong first-seen record so the next resume agrees
			if cur, _ := sessionChatPermission(id); cur != perm {
				_ = setChatPermission(id, perm)
			}
		}
		if _, err := restartSessionKeeping(json.RawMessage(fmt.Sprintf(`{"id":%q}`, id)), perm); err != nil {
			return label, err
		}
		// a respawn that ends at a startup dialog or a closed pane is a
		// failure: it shows on the row and the session is skipped
		return label, waitRestartSettled(e.TmuxSocket, e.TmuxPane, restartSettleWindow)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			upgradeOneIdleSession(time.Now(), list, restart)
		}
	}
}
