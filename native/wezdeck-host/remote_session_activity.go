package main

// A running agent's newest step, for the 会话 list's 进行中 row
// (docs/remote-sessions.md): its last sentence or tool call in the parsed
// transcript (loadTranscript: incremental, shared with the detail page), cut
// to one line. Only running sessions pay for it — the list is polled every
// few seconds — and only the transcript's tail is looked at.

import (
	"os"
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
	// a first line this short ending in a colon ("结果：") is a label: the
	// line after it says what is happening
	activityLabelRunes = 24
)

// latestActivity: root is the session's worktree (else its cwd); a path
// under it reads relative to it, one under the home directory from ~.
func latestActivity(path, agent, root string) *sessionActivity {
	t, err := loadTranscript(path, agent)
	if err != nil {
		return nil
	}
	transcriptsMu.Lock()
	a := activityOf(t.messages)
	transcriptsMu.Unlock()
	if a != nil && a.Role == "tool" {
		home, _ := os.UserHomeDir()
		a.Text = shortenPaths(a.Text, root, home)
	}
	return a
}

// shortenPaths: "Edit /home/me/repo/scripts/x.sh" → "Edit scripts/x.sh" under
// root, "~/other/y" under home — a long absolute path, cut to one line, left
// only its common prefix visible.
func shortenPaths(text, root, home string) string {
	root = strings.TrimRight(root, "/")
	if root != "" && root != home {
		text = strings.ReplaceAll(text, root+"/", "")
	}
	if home = strings.TrimRight(home, "/"); home != "" {
		text = strings.ReplaceAll(text, home+"/", "~/")
	}
	return text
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
// cut to activityMaxRunes. A short label line ("结果：") gives way to the
// line after it.
func activityLine(text string) string {
	first := ""
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		line = strings.TrimLeft(line, "#>*-` ")
		line = strings.ReplaceAll(line, "**", "")
		line = strings.ReplaceAll(line, "`", "")
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if first == "" && isLabelLine(line) {
			first = line
			continue
		}
		return clipRunes(line, activityMaxRunes)
	}
	return clipRunes(first, activityMaxRunes)
}

func isLabelLine(line string) bool {
	return (strings.HasSuffix(line, "：") || strings.HasSuffix(line, ":")) &&
		utf8.RuneCountInString(line) <= activityLabelRunes
}

func clipRunes(line string, max int) string {
	if utf8.RuneCountInString(line) <= max {
		return line
	}
	return string([]rune(line)[:max]) + "…"
}
