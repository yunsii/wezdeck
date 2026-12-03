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

const autoTitleMaxSteps = 20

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
// updates it in place; a step that only repeats the goal title is skipped.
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
	steps = append(steps, step)
	if len(steps) > autoTitleMaxSteps {
		steps = steps[len(steps)-autoTitleMaxSteps:]
	}
	last.Steps = steps
	return history
}

// resolveSessionSubtitle: the current step shown under the title, only while
// the title is left to auto-titling (a manual name is not re-evaluated, so a
// stored step would go stale).
func resolveSessionSubtitle(sessionID, path, agent string) string {
	if sessionID == "" || manualSessionTitle(sessionID, path, agent) != "" {
		return ""
	}
	rec, ok := loadAutoTitles()[sessionID]
	if !ok || rec.Locked {
		return ""
	}
	return rec.Subtitle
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
