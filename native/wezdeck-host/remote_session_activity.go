package main

// A running agent's newest step, for the 会话 list's 进行中 row
// (docs/remote-sessions.md): its last sentence or tool call in the parsed
// transcript (loadTranscript: incremental, shared with the detail page), cut
// to one line. Only running sessions pay for it — the list is polled every
// few seconds — and only the transcript's tail is looked at.

import (
	"strings"
	"unicode/utf8"
)

type sessionActivity struct {
	Role string `json:"role"` // assistant | tool
	// Text: one line; a tool call reads "<tool> <target>" as on the detail page
	Text    string `json:"text"`
	Tool    string `json:"tool,omitempty"`
	Pending bool   `json:"pending,omitempty"`
	TS      string `json:"ts,omitempty"`
}

const (
	activityMaxRunes = 160
	// how far back to look for a step before giving up (the prompt stands)
	activityLookback = 40
)

func latestActivity(path, agent string) *sessionActivity {
	t, err := loadTranscript(path, agent)
	if err != nil {
		return nil
	}
	transcriptsMu.Lock()
	defer transcriptsMu.Unlock()
	return activityOf(t.messages)
}

// activityOf: the newest assistant sentence or tool call of the current turn;
// nil while the turn has none yet (its prompt is what the row shows).
func activityOf(msgs []chatMessage) *sessionActivity {
	for i := len(msgs) - 1; i >= 0 && i >= len(msgs)-activityLookback; i-- {
		m := msgs[i]
		switch m.Role {
		case "user":
			return nil
		case "assistant":
			if line := activityLine(m.Text); line != "" {
				return &sessionActivity{Role: "assistant", Text: line, TS: m.TS}
			}
		case "tool":
			text := m.Text
			if m.Kind == toolKindCommand {
				text = withoutLeadingCd(text, m.Tool)
			}
			if line := activityLine(text); line != "" {
				return &sessionActivity{Role: "tool", Text: line, Tool: m.Tool, Pending: m.Pending, TS: m.TS}
			}
		}
	}
	return nil
}

// withoutLeadingCd: "Bash cd /a/long/path && pnpm test" → "Bash pnpm test":
// the directory is the row's worktree already, the command is the news.
func withoutLeadingCd(text, tool string) string {
	prefix := tool + " "
	if tool == "" || !strings.HasPrefix(text, prefix+"cd ") {
		return text
	}
	rest := text[len(prefix):]
	if i := strings.Index(rest, " && "); i > 0 && !strings.Contains(rest[:i], "\n") {
		return prefix + strings.TrimSpace(rest[i+4:])
	}
	return text
}

// activityLine: the first line with words, without Markdown's leading marks,
// cut to activityMaxRunes.
func activityLine(text string) string {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		line = strings.TrimLeft(line, "#>*-` ")
		line = strings.ReplaceAll(line, "**", "")
		line = strings.ReplaceAll(line, "`", "")
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if utf8.RuneCountInString(line) > activityMaxRunes {
			runes := []rune(line)
			line = string(runes[:activityMaxRunes]) + "…"
		}
		return line
	}
	return ""
}
