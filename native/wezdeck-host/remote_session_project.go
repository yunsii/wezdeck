package main

import (
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

// Session list projection helpers split out of remote_session.go:
//   - dropEmptyHandoffSplashes: hides idle empty splash cards when the prior
//     session still runs on another pane with real chat (short-circuits in O(N)
//     in-memory when no handoff target exists, avoiding transcript I/O).

// sessionHasVisibleChat: at least one user/assistant/tool line the phone
// would render (harness-only user rows do not count).
func sessionHasVisibleChat(id string) bool {
	path, agent := findTranscript(id)
	if path == "" {
		return false
	}
	tr, err := loadTranscript(path, agent)
	if err != nil || tr == nil {
		return false
	}
	for _, m := range tr.messages {
		if m.Role == "user" || m.Role == "assistant" || m.Role == "tool" {
			return true
		}
	}
	return false
}

// dropEmptyHandoffSplashes removes idle empty cards that only exist because
// this pane's cleared_to pointed here, while the prior session id is still
// listed (alive on another pane) with real chat — the resume-to-splash case.
func dropEmptyHandoffSplashes(cards []sessionCard, recent []attention.Recent) []sessionCard {
	listed := make(map[string]bool, len(cards))
	for _, c := range cards {
		listed[c.ID] = true
	}
	handoffTarget := map[string]bool{}
	for _, r := range recent {
		next := r.ClearedTo
		if !attention.SessionIDPattern.MatchString(next) || !listed[next] || !listed[r.SessionID] {
			continue
		}
		handoffTarget[next] = true
	}
	if len(handoffTarget) == 0 {
		return cards
	}
	targetWorktrees := map[string]bool{}
	for _, c := range cards {
		if handoffTarget[c.ID] && c.Status == "idle" {
			key := c.Worktree
			if key == "" {
				key = c.Cwd
			}
			targetWorktrees[key] = true
		}
	}
	if len(targetWorktrees) == 0 {
		return cards
	}
	visible := map[string]bool{}
	hasContent := map[string]bool{}
	for _, c := range cards {
		key := c.Worktree
		if key == "" {
			key = c.Cwd
		}
		if !targetWorktrees[key] {
			continue
		}
		v := sessionHasVisibleChat(c.ID)
		visible[c.ID] = v
		if v {
			hasContent[key] = true
		}
	}
	out := make([]sessionCard, 0, len(cards))
	for _, c := range cards {
		key := c.Worktree
		if key == "" {
			key = c.Cwd
		}
		if !visible[c.ID] && c.Status == "idle" && hasContent[key] && handoffTarget[c.ID] {
			continue
		}
		out = append(out, c)
	}
	return out
}
