package main

// Second-level title (二级标题) for auto-titled sessions: the title names the
// session's overall goal and stays put, while the step names the sub-task
// being worked on now. The title CLI answers it on a second line
// (`STEP: <step>` or `STEP: UNCHANGED`); each new step is recorded under the
// current goal in history[].steps so 任务轨迹 shows the path a long session
// took instead of a single line.

import (
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

const (
	autoTitleMaxSteps     = 20
	autoTitleStepLookback = 3
)

type autoTitleStep struct {
	Title     string `json:"title"`
	At        int64  `json:"at"`
	UserTurns int    `json:"user_turns,omitempty"`
}

var autoTitleStepPrefixes = []string{"STEP:", "STEP：", "step:", "step：", "Step:", "Step：", "步骤：", "步骤:"}

func cutStepPrefix(line string) (string, bool) {
	for _, p := range autoTitleStepPrefixes {
		if rest, ok := strings.CutPrefix(line, p); ok {
			return strings.TrimSpace(rest), true
		}
	}
	return line, false
}

// parseAutoTitleStep returns the step named on a `STEP:` line; "" when the
// output has none or says UNCHANGED (keep the current step).
func parseAutoTitleStep(raw string) string {
	for _, l := range strings.Split(raw, "\n") {
		rest, ok := cutStepPrefix(strings.TrimSpace(l))
		if !ok {
			continue
		}
		step := cleanAutoTitleLine(rest)
		upper := strings.ToUpper(step)
		if upper == "" || strings.HasPrefix(upper, "UNCHANGED") || strings.HasPrefix(upper, "KEEP") ||
			strings.EqualFold(step, "none") || len([]rune(step)) < 2 {
			return ""
		}
		return strutil.Clip(step, autoTitleMaxRunes)
	}
	return ""
}

// appendTitleStep records step under the newest history item (the current
// goal). A rewording of the latest step (same text or similar enough)
// updates it in place, a return to one of the steps just before is not
// repeated, and a step that only repeats the goal title is skipped.
func appendTitleStep(history []autoTitleHistoryItem, step autoTitleStep) []autoTitleHistoryItem {
	step.Title = strings.TrimSpace(step.Title)
	if step.Title == "" || len(history) == 0 {
		return history
	}
	last := &history[len(history)-1]
	if normalizeTitleForCompare(last.Title) == normalizeTitleForCompare(step.Title) {
		return history
	}
	steps := append([]autoTitleStep(nil), last.Steps...)
	if n := len(steps); n > 0 {
		prev := &steps[n-1]
		if normalizeTitleForCompare(prev.Title) == normalizeTitleForCompare(step.Title) ||
			titleSimilarity(prev.Title, step.Title) >= autoTitleSimilarityThresh {
			prev.Title = step.Title
			if step.UserTurns > prev.UserTurns {
				prev.UserTurns = step.UserTurns
			}
			last.Steps = steps
			return history
		}
	}
	// back to a step from just before (A → B → A): the subtitle moves back,
	// the trail does not repeat it
	for i := len(steps) - 2; i >= 0 && i >= len(steps)-autoTitleStepLookback; i-- {
		if normalizeTitleForCompare(steps[i].Title) == normalizeTitleForCompare(step.Title) ||
			titleSimilarity(steps[i].Title, step.Title) >= autoTitleSimilarityThresh {
			return history
		}
	}
	steps = append(steps, step)
	if len(steps) > autoTitleMaxSteps {
		steps = steps[len(steps)-autoTitleMaxSteps:]
	}
	last.Steps = steps
	return history
}

// resolveSessionSubtitle: the current step shown under the title, auto or
// manual (a manual name is evaluated for its step only, mergeStepOnly).
func resolveSessionSubtitle(sessionID, path, agent string) string {
	if sessionID == "" {
		return ""
	}
	return loadAutoTitles()[sessionID].Subtitle
}

// currentGoalSteps lists the steps recorded under the newest goal (oldest to
// newest), for the title prompt.
func currentGoalSteps(history []autoTitleHistoryItem, n int) []string {
	if len(history) == 0 {
		return nil
	}
	steps := history[len(history)-1].Steps
	if len(steps) > n {
		steps = steps[len(steps)-n:]
	}
	out := make([]string, 0, len(steps))
	for _, s := range steps {
		if s.Title != "" {
			out = append(out, s.Title)
		}
	}
	return out
}

// manualStepPrompt marks a session under a manual name: the title CLI keeps
// the title (first line UNCHANGED) and only its STEP line is used.
func manualStepPrompt(ctx autoTitleContext, manual string) autoTitleContext {
	ctx.manual = true
	ctx.promptText = "Title fixed by the user (keep it, answer UNCHANGED): " +
		strutil.Clip(manual, 80) + "\n" + ctx.promptText
	return ctx
}

// mergeStepOnly records a step for a session under a manual name (entry.Title
// is that name). The stored title, lock and released name stay; the manual
// name joins the task history so its steps sit under it.
func mergeStepOnly(existing, entry autoTitleEntry) autoTitleEntry {
	out := existing
	if out.Agent == "" {
		out.Agent = entry.Agent
	}
	out.UpdatedAt = entry.UpdatedAt
	out.UserTurns = entry.UserTurns
	out.LastDigest = entry.LastDigest
	step := strings.TrimSpace(entry.Subtitle)
	if step == "" || normalizeTitleForCompare(step) == normalizeTitleForCompare(entry.Title) ||
		normalizeTitleForCompare(step) == normalizeTitleForCompare(existing.Subtitle) {
		return out
	}
	at := entry.SubtitleAt
	if at == 0 {
		at = entry.UpdatedAt
	}
	history := appendTitleHistory(seedHistoryFromEntry(existing), autoTitleHistoryItem{
		Title: strings.TrimSpace(entry.Title), At: at, UserTurns: entry.UserTurns, Source: "manual",
	}, autoTitleShift)
	out.History = appendTitleStep(history, autoTitleStep{Title: step, At: at, UserTurns: entry.UserTurns})
	out.Subtitle, out.SubtitleAt = step, at
	return out
}
