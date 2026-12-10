package main

// Task history (任务轨迹) merging for the auto-titler: how a title evaluation,
// a manual rename or a step folds into a session's stored entry.

import "strings"

func seedHistoryFromEntry(e autoTitleEntry) []autoTitleHistoryItem {
	if len(e.History) > 0 {
		return cloneAutoTitleHistory(e.History)
	}
	if strings.TrimSpace(e.Title) == "" {
		return nil
	}
	src := "auto"
	if e.Locked {
		src = "manual"
	}
	return []autoTitleHistoryItem{{
		Title:     e.Title,
		At:        e.UpdatedAt,
		UserTurns: e.UserTurns,
		Source:    src,
		Provider:  e.Provider,
	}}
}

func appendTitleHistory(prev []autoTitleHistoryItem, next autoTitleHistoryItem, action autoTitleAction) []autoTitleHistoryItem {
	next.Title = strings.TrimSpace(next.Title)
	out := cloneAutoTitleHistory(prev)
	if next.Title == "" {
		return out
	}
	if len(out) == 0 {
		next.EndedAt = 0
		return []autoTitleHistoryItem{next}
	}
	last := &out[len(out)-1]
	if normalizeTitleForCompare(last.Title) == normalizeTitleForCompare(next.Title) {
		if next.Provider != "" && last.Provider == "" {
			last.Provider = next.Provider
		}
		if next.UserTurns > last.UserTurns {
			last.UserTurns = next.UserTurns
		}
		return out
	}
	isRefine := action == autoTitleRefine
	if !isRefine && next.Source == "auto" && last.Source == "auto" {
		if titleSimilarity(last.Title, next.Title) >= autoTitleSimilarityThresh {
			isRefine = true
		} else if last.At > 0 && next.At > last.At &&
			next.At-last.At < autoTitleRefineWindow.Milliseconds() &&
			last.UserTurns > 0 && next.UserTurns > 0 &&
			next.UserTurns-last.UserTurns <= 1 {
			isRefine = true
		}
	}
	if isRefine {
		last.Title = next.Title
		if next.Provider != "" {
			last.Provider = next.Provider
		}
		if next.UserTurns > last.UserTurns {
			last.UserTurns = next.UserTurns
		}
		return out
	}
	if next.At > last.At {
		last.EndedAt = next.At
	}
	next.EndedAt = 0
	out = append(out, next)
	if len(out) > autoTitleMaxHistory {
		out = out[len(out)-autoTitleMaxHistory:]
	}
	return out
}

// mergeAutoTitle folds a title evaluation (or a manual rename) into the
// stored entry: released name, current step and task history.
func mergeAutoTitle(existing, entry autoTitleEntry, action autoTitleAction) autoTitleEntry {
	// An automatic update keeps the released manual name; a new manual
	// rename (Locked) starts over.
	if !entry.Locked && entry.Released == "" {
		entry.Released = existing.Released
	}
	if normalizeTitleForCompare(entry.Subtitle) == normalizeTitleForCompare(entry.Title) {
		entry.Subtitle, entry.SubtitleAt = "", 0
	}
	// A save without a new step keeps the current one, unless the goal moved
	// on (the old step belongs to the previous title) or a manual rename.
	newStep := entry.Subtitle != "" &&
		normalizeTitleForCompare(entry.Subtitle) != normalizeTitleForCompare(existing.Subtitle)
	sameGoal := normalizeTitleForCompare(entry.Title) == normalizeTitleForCompare(existing.Title) ||
		action != autoTitleShift
	if entry.Subtitle == "" && !entry.Locked && sameGoal {
		entry.Subtitle, entry.SubtitleAt = existing.Subtitle, existing.SubtitleAt
	}
	history := seedHistoryFromEntry(existing)
	if action == autoTitleUnchanged {
		if len(history) == 0 && strings.TrimSpace(entry.Title) != "" {
			src := "auto"
			if entry.Locked {
				src = "manual"
			}
			history = []autoTitleHistoryItem{{
				Title:     strings.TrimSpace(entry.Title),
				At:        entry.UpdatedAt,
				UserTurns: entry.UserTurns,
				Source:    src,
				Provider:  entry.Provider,
			}}
		}
	} else if strings.TrimSpace(entry.Title) != "" {
		src := "auto"
		if entry.Locked {
			src = "manual"
		} else if entry.source != "" {
			src = entry.source
		}
		history = appendTitleHistory(history, autoTitleHistoryItem{
			Title:     strings.TrimSpace(entry.Title),
			At:        entry.UpdatedAt,
			UserTurns: entry.UserTurns,
			Source:    src,
			Provider:  entry.Provider,
		}, action)
	}
	if newStep && !entry.Locked {
		if entry.SubtitleAt == 0 {
			entry.SubtitleAt = entry.UpdatedAt
		}
		history = appendTitleStep(history, autoTitleStep{
			Title: entry.Subtitle, At: entry.SubtitleAt, UserTurns: entry.UserTurns,
		})
	}
	entry.History = history
	return entry
}
