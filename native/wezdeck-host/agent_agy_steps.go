package main

// Agy's task list (update_steps) and how long its transcript has been silent.
// Every update_steps call carries the whole list, so the newest one is the
// state. Agy writes a reply only once it is complete: a long one (28k tokens,
// 3 min 16 s on 2026-12-28) leaves no trace meanwhile and read as a hang.

import (
	"fmt"
	"os"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

type stepItem struct {
	Title  string `json:"title"`
	Status string `json:"status"` // done | in_progress | pending | failed | skipped
}

type stepList struct {
	Items []stepItem `json:"items"`
	// Since: when the current step became current (ms)
	Since int64 `json:"since,omitempty"`

	at       int64 // the newest update_steps (ms)
	userNext bool  // a prompt came after it
}

const (
	maxStepItems = 40
	// a silence this long is worth a log row (the page shows it from here too)
	quietLogAfter = time.Minute
)

// current: the step in progress, else the first one still to do; -1 when
// every step is settled.
func (l *stepList) current() int {
	pending := -1
	for i, item := range l.Items {
		switch item.Status {
		case "in_progress":
			return i
		case "done", "failed", "skipped":
		default:
			if pending < 0 {
				pending = i
			}
		}
	}
	return pending
}

func (t *transcript) setAgySteps(input map[string]any, at int64) {
	raw, _ := input["steps"].([]any)
	next := &stepList{Since: at, at: at}
	for _, r := range raw {
		m, _ := r.(map[string]any)
		if title := strutil.MapString(m, "title"); title != "" && len(next.Items) < maxStepItems {
			next.Items = append(next.Items, stepItem{Title: strutil.Clip(title, 200), Status: strutil.MapString(m, "status")})
		}
	}
	if len(next.Items) == 0 {
		t.steps = nil
		return
	}
	if prev := t.steps; prev != nil {
		was, now := prev.current(), next.current()
		if was >= 0 && now >= 0 && prev.Items[was] == next.Items[now] {
			next.Since = prev.Since
		}
	}
	t.steps = next
}

// liveSteps: the list while its turn goes on and a step is left. A list the
// agent dropped does not come back under a later, unrelated prompt; a prompt
// queued into the same turn keeps it.
func (t *transcript) liveSteps(status string, turnStarted int64) *stepList {
	l := t.steps
	if l == nil || (status != "running" && status != "waiting") || l.current() < 0 {
		return nil
	}
	if l.userNext && (turnStarted == 0 || l.at < turnStarted) {
		return nil
	}
	return l
}

// agyQuietSince: the transcript's last write (ms) while the model is writing
// a reply — running, with no call out — else 0.
func (t *transcript) agyQuietSince(path, status, runningKind string) int64 {
	if status != "running" || runningKind != "" || len(t.agyPending) > 0 {
		return 0
	}
	info, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return info.ModTime().UnixMilli()
}

// addAgyProgress puts `steps` and `quiet_since` on a session reply and logs
// each change once. The caller holds transcriptsMu.
func addAgyProgress(out map[string]any, t *transcript, id, path, status, runningKind string, turnStarted int64) {
	state := ""
	if l := t.liveSteps(status, turnStarted); l != nil {
		out["steps"] = l
		state = fmt.Sprintf("step=%d total=%d", l.current()+1, len(l.Items))
	}
	if state != t.stepsLogged {
		t.stepsLogged = state
		if state == "" {
			state = "outcome=hidden"
		} else {
			state = "outcome=shown " + state
		}
		hostlog.Logf("session_steps", "id=%s %s", id, state)
	}
	if quiet := t.agyQuietSince(path, status, runningKind); quiet > 0 {
		out["quiet_since"] = quiet
		if ms := time.Now().UnixMilli() - quiet; ms >= quietLogAfter.Milliseconds() && t.quietLogged != quiet {
			t.quietLogged = quiet
			hostlog.Logf("session_quiet", "id=%s agent=agy quiet_ms=%d", id, ms)
		}
	}
}
