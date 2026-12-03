package main

// `clear` (signed write): the phone's swipe "mark as read" — the same as
// Ctrl+X in the Alt+/ picker: archive one live attention entry into
// recent[] and nudge the badge counters (attention-jump.sh --forget). Only
// a session the relay lists can be cleared, and only while its entry still
// has the ts read here (--only-if-ts), so an entry that just changed state
// (a fresh question) is not swallowed.
//
// The session page also sends it on its own once a `done` session has been
// on screen for a moment (seen on the web = seen, like focus-ack at the
// desk). That call names the `ts` and `status` it saw: when the entry has
// moved on since (a new turn, a question), nothing is cleared and the reply
// says skipped — never an error, never the newer state swallowed.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func clearAttention(args json.RawMessage) (any, error) {
	var a struct {
		ID     string `json:"id"`
		TS     int64  `json:"ts"`
		Status string `json:"status"`
	}
	if json.Unmarshal(args, &a) != nil || !attention.SessionIDPattern.MatchString(a.ID) {
		return nil, errors.New("clear: bad session id")
	}
	entries, err := liveSessions()
	if err != nil {
		return nil, err
	}
	e, ok := entries[a.ID]
	if !ok {
		return nil, errors.New("clear: session not found (ended or not tracked)")
	}
	if (a.TS != 0 && e.TS != a.TS) || (a.Status != "" && e.Status != a.Status) {
		return map[string]any{"v": 1, "ok": true, "id": a.ID, "skipped": "changed"}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bash",
		filepath.Join(wezrepo.Root(), "scripts", "runtime", "attention-jump.sh"),
		"--forget", a.ID, "--only-if-ts", strconv.FormatInt(e.TS, 10))
	// the file this process read (a test stack's fixture, never the live state)
	cmd.Env = attention.ScriptEnv(os.Environ())
	out, err := cmd.CombinedOutput()
	outcome, detail := forgetOutcome(string(out))
	hostlog.Logf("attention_clear", "id=%s ts=%d outcome=%s %s", a.ID, e.TS, outcome, detail)
	if err != nil {
		return nil, fmt.Errorf("clear: %v %s", err, strutil.Clip(string(out), 200))
	}
	switch outcome {
	case "removed":
		return map[string]any{"v": 1, "ok": true, "id": a.ID}, nil
	case "skipped":
		// the script saw another ts than this read: the entry moved on in
		// between, or the script read another file — the page rolls back
		return map[string]any{"v": 1, "ok": true, "id": a.ID, "skipped": "changed"}, nil
	default:
		return nil, fmt.Errorf("clear: attention entry not removed (%s) %s", outcome, strutil.Clip(string(out), 200))
	}
}

// forgetOutcome: the `forget=` line attention-jump.sh --forget prints
// (removed / skipped / failed; unknown when there is none) and the rest of it.
func forgetOutcome(out string) (string, string) {
	for _, line := range strings.Split(out, "\n") {
		if rest, ok := strings.CutPrefix(strings.TrimSpace(line), "forget="); ok {
			outcome, detail, _ := strings.Cut(rest, " ")
			return outcome, detail
		}
	}
	return "unknown", ""
}
