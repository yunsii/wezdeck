package main

// Re-title dialog (会话信息 › 任务轨迹 › 重新命名): the user asks for title
// candidates drawn from the latest activity, optionally with a one-shot
// guidance line, then picks one. Unlike a rename the pick is not a lock: the
// background auto-titler keeps going from it (history source "guided").

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

const autoTitleMaxSuggestions = 3

var suggestionNumbering = regexp.MustCompile(`^(\d+|[一二三])\s*[.)、:：]\s*`)

// parseAutoTitleSuggestions keeps up to 3 distinct, cleaned candidate titles
// from the suggest-mode CLI output, dropping the current title.
func parseAutoTitleSuggestions(raw, current string) []string {
	var out []string
	seen := map[string]bool{normalizeTitleForCompare(current): true}
	for _, l := range strings.Split(raw, "\n") {
		line := strings.TrimSpace(l)
		if line == "" || strings.HasPrefix(line, "```") {
			continue
		}
		if _, isStep := cutStepPrefix(line); isStep {
			continue
		}
		line = suggestionNumbering.ReplaceAllString(line, "")
		for _, p := range []string{"REFINE:", "REFINE：", "SHIFT:", "SHIFT："} {
			line = strings.TrimSpace(strings.TrimPrefix(line, p))
		}
		line = cleanAutoTitleLine(line)
		upper := strings.ToUpper(line)
		if len([]rune(line)) < 2 || strings.HasPrefix(upper, "UNCHANGED") ||
			strings.Contains(line, "__PROVIDER_UNAVAILABLE__") ||
			strings.HasPrefix(strings.ToLower(line), "error:") ||
			strings.HasPrefix(line, "我先") || strings.HasPrefix(line, "我将") {
			continue
		}
		line = strutil.Clip(line, autoTitleMaxRunes)
		key := normalizeTitleForCompare(line)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, line)
		if len(out) == autoTitleMaxSuggestions {
			break
		}
	}
	return out
}

// prepareRetitle builds the evaluation input for a live session. A manual
// name is the current title; allowManual=false refuses it (a plain refresh
// cannot change a manual name).
func prepareRetitle(sessionID string, allowManual bool) (autoTitleCandidate, error) {
	entries, err := liveSessions()
	if err != nil {
		return autoTitleCandidate{}, err
	}
	e, ok := entries[sessionID]
	if !ok {
		return autoTitleCandidate{}, errors.New("session is not active")
	}
	path, agent := findTranscript(sessionID)
	if path == "" || agent == "" {
		return autoTitleCandidate{}, errors.New("session has no transcript yet")
	}
	manual := manualSessionTitle(sessionID, path, agent)
	if manual != "" && !allowManual {
		return autoTitleCandidate{}, errors.New("session title is manual; restore auto-titling first")
	}
	prev, hasPrev := loadAutoTitles()[sessionID]
	currentTitle := prev.Title
	if manual != "" {
		currentTitle = manual
	} else if currentTitle == "" && agent != "claude" {
		currentTitle = readSessionTitle(path, agent)
	}
	tctx := buildAutoTitleContext(e, path, agent, currentTitle, prev.History)
	if tctx.substantiveUsers == 0 {
		return autoTitleCandidate{}, errors.New("session has no substantive user message yet")
	}
	return autoTitleCandidate{
		id: sessionID, entry: e, path: path, agent: agent,
		currentTitle: currentTitle, prev: prev, hasPrev: hasPrev,
		ctx: tctx, trigger: "manual",
	}, nil
}

// suggestSessionTitles answers the re-title dialog: 3 candidates from the
// latest activity, steered by the user's one-shot hint (not stored).
func suggestSessionTitles(sessionID, hint string) (any, error) {
	c, err := prepareRetitle(sessionID, true)
	if err != nil {
		return nil, err
	}
	hint = strings.TrimSpace(hint)
	tctx := retitlePrompt(c.ctx, hint)
	started := time.Now()
	runCtx, cancel := context.WithTimeout(context.Background(), autoTitleExecTimeout)
	defer cancel()
	raw, provider, err := runAutoTitleSuggestFunc(runCtx, tctx.promptText)
	elapsed := time.Since(started).Milliseconds()
	if err != nil {
		outcome := "error"
		if runCtx.Err() == context.DeadlineExceeded {
			outcome = "timeout"
		}
		hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=suggest outcome=%s hint=%t latency_ms=%d",
			c.id, c.agent, provider, outcome, hint != "", elapsed)
		return nil, err
	}
	cands := parseAutoTitleSuggestions(raw, c.currentTitle)
	hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=suggest outcome=suggested count=%d hint=%t latency_ms=%d",
		c.id, c.agent, provider, len(cands), hint != "", elapsed)
	if len(cands) == 0 {
		return nil, errors.New("no title suggestions; try again")
	}
	return map[string]any{
		"candidates": cands,
		"current":    c.currentTitle,
		"provider":   provider,
	}, nil
}

// applyGuidedTitle makes the picked title the session's auto title. A manual
// name is handed back to auto-titling first (as 恢复自动标题 does); the turn
// count and digest move to now so the next sweep waits for new work.
func applyGuidedTitle(sessionID, title string) (any, error) {
	title = cleanAutoTitleLine(strings.TrimSpace(strings.Join(strings.Fields(title), " ")))
	if len([]rune(title)) < 2 {
		return nil, errors.New("title is too short")
	}
	title = strutil.Clip(title, autoTitleMaxRunes)
	path, agent := findTranscript(sessionID)
	if path == "" || agent == "" {
		return nil, errors.New("session has no transcript yet")
	}
	if manualSessionTitle(sessionID, path, agent) != "" {
		if err := unlockSessionTitle(sessionID); err != nil {
			return nil, err
		}
	}
	prev := loadAutoTitles()[sessionID]
	tctx := buildAutoTitleContext(attention.Entry{}, path, agent, title, prev.History)
	turns, digest := tctx.substantiveUsers, tctx.digest
	if turns == 0 {
		turns, digest = prev.UserTurns, prev.LastDigest
	}
	if err := saveAutoTitleEntryWithAction(sessionID, autoTitleEntry{
		Title:      title,
		Agent:      agent,
		UpdatedAt:  time.Now().UnixMilli(),
		UserTurns:  turns,
		LastDigest: digest,
		source:     "guided",
	}, autoTitleShift); err != nil {
		return nil, err
	}
	getActiveTitler().clearFailure(sessionID)
	hostlog.Logf("session_title_auto", "session_id=%s agent=%s trigger=guided outcome=applied len=%d",
		sessionID, agent, len([]rune(title)))
	return map[string]any{"ok": true, "title": title}, nil
}
