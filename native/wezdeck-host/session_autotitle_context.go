package main

// What the auto-titler shows the title CLI (session_autotitle.go): the
// opening and recent substantive user turns, the branch, earlier titles and
// the latest reply — with platform session references collapsed so a
// referenced session's title is never copied.

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

var trivialAckWords = map[string]bool{
	"ok": true, "okay": true, "yes": true, "y": true, "no": true, "n": true,
	"go": true, "do it": true, "continue": true, "fix": true, "fix it": true,
	"ship": true, "ship it": true, "lgtm": true, "done": true, "thanks": true,
	"thx": true, "ty": true, "proceed": true, "sure": true, "yep": true,
	"可以": true, "好": true, "好的": true, "嗯": true, "行": true, "继续": true,
	"修复": true, "修吧": true, "改吧": true, "上线": true, "发布": true, "落地": true,
	"继续优化": true, "提交": true, "收到": true, "明白": true, "确认": true, "对": true,
	"是的": true, "没错": true, "同意": true, "开始": true, "开始吧": true, "弄吧": true,
}

const (
	// autoTitleOpeningMaxAge: user turns after the title was named during
	// which the opening turns are still shown to the title CLI.
	autoTitleOpeningMaxAge = 20
	// autoTitlePromptSteps: latest steps under the current title shown, the
	// evidence for a drift away from it.
	autoTitlePromptSteps = 8
	// autoTitleHintMaxRunes caps the re-title dialog's guidance line.
	autoTitleHintMaxRunes = 200
)

func isSubstantivePrompt(text string) bool {
	s := strings.TrimSpace(text)
	if s == "" || strings.HasPrefix(s, "<") || strings.HasPrefix(s, "/") {
		return false
	}
	norm := strings.ToLower(strings.TrimRight(s, "。！!？?.，,~ "))
	if norm == "" || trivialAckWords[norm] {
		return false
	}
	return len([]rune(norm)) >= 4
}

type autoTitleContext struct {
	promptText       string
	substantiveUsers int
	digest           string
	// manual: the title is a manual name; only the STEP line is used
	manual bool
}

// A session reference block is the platform's own format
// (remote_reference.go, 复制引用): a "[wezdeck 会话] <title>（<agent>）" line and
// session_id / transcript / cwd / tmux field lines. Fed raw, its title line was
// copied as the referencing session's title, so it collapses to a marker and
// only the user's own words stay. Text typed straight after a field value on
// the same line (a paste without a newline) is kept.
var (
	sessionRefHead   = regexp.MustCompile(`^\[wezdeck 会话\] .*$`)
	sessionRefFields = []*regexp.Regexp{
		regexp.MustCompile(`^session_id: \S+`),
		regexp.MustCompile(`^transcript: \S+`),
		regexp.MustCompile(`^cwd: [^\s（]+(（分支 [^）]*）)?`),
		regexp.MustCompile(`^tmux: (-S \S+ )?-t [^\s（]+(（会话 [^）]*）)?`),
	}
	codeFence = regexp.MustCompile("^```[\\w-]*$")
)

const sessionRefMarker = "（引用了另一个会话）"

func stripSessionReferences(s string) string {
	var out []string
	inRef := false
	for _, line := range strings.Split(s, "\n") {
		t := strings.TrimSpace(line)
		if sessionRefHead.MatchString(t) {
			out = append(out, sessionRefMarker)
			inRef = true
			continue
		}
		if inRef {
			matched := false
			for _, re := range sessionRefFields {
				if loc := re.FindStringIndex(t); loc != nil {
					t = strings.TrimSpace(t[loc[1]:])
					matched = true
					break
				}
			}
			if matched {
				if t != "" {
					out = append(out, t)
					inRef = false
				}
				continue
			}
			inRef = false
		}
		if codeFence.MatchString(t) {
			continue
		}
		out = append(out, line)
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func titleLine(s string, n int) string {
	return strutil.Clip(strings.Join(strings.Fields(s), " "), n)
}

func buildAutoTitleContext(e attention.Entry, path, agent, currentTitle string, history []autoTitleHistoryItem) autoTitleContext {
	t, err := loadTranscript(path, agent)
	if err != nil || t == nil || len(t.messages) == 0 {
		return autoTitleContext{}
	}
	var allUsers []string
	var opening []int // indexes into allUsers of the first substantive turns
	substantive := 0
	lastAssistant := ""
	for _, m := range t.messages {
		switch m.Role {
		case "user":
			s := strings.TrimSpace(m.Text)
			if s == "" || strings.HasPrefix(s, "<") {
				continue
			}
			s = stripSessionReferences(s)
			if s == "" {
				continue
			}
			allUsers = append(allUsers, s)
			if isSubstantivePrompt(s) {
				substantive++
				if len(opening) < 2 {
					opening = append(opening, len(allUsers)-1)
				}
			}
		case "assistant":
			if s := strings.TrimSpace(m.Text); s != "" {
				lastAssistant = s
			}
		}
	}
	if substantive == 0 {
		return autoTitleContext{}
	}

	// The last 5 user turns, plus the opening ones so a long session keeps
	// its overall goal in view instead of naming itself after the newest step.
	const maxUsers = 5
	recentFrom := len(allUsers) - maxUsers
	if recentFrom < 0 {
		recentFrom = 0
	}
	recentUsers := allUsers[recentFrom:]

	var b strings.Builder
	if currentTitle != "" {
		fmt.Fprintf(&b, "Current title: %s\n", strutil.Clip(currentTitle, 80))
	} else {
		b.WriteString("Current title: (none)\n")
	}
	if e.WindowName != "" && e.GitBranch != "" {
		fmt.Fprintf(&b, "Workspace: %s (%s)\n", e.WindowName, e.GitBranch)
	} else if e.GitBranch != "" {
		fmt.Fprintf(&b, "Branch: %s\n", e.GitBranch)
	} else if e.WindowName != "" {
		fmt.Fprintf(&b, "Window: %s\n", e.WindowName)
	}
	fmt.Fprintf(&b, "User turns so far: %d\n", substantive)
	// An old title: show how long ago it was named instead of the opening
	// turns, which anchored a drifting session to its first task forever.
	titleSetAt := -1
	if currentTitle != "" && len(history) > 0 {
		titleSetAt = history[len(history)-1].UserTurns
	}
	showOpening := titleSetAt < 0 || substantive-titleSetAt <= autoTitleOpeningMaxAge
	if !showOpening {
		fmt.Fprintf(&b, "The current title was set at user turn %d; %d user turns since.\n", titleSetAt, substantive-titleSetAt)
	}
	if steps := currentGoalSteps(history, autoTitlePromptSteps); len(steps) > 0 {
		total := len(history[len(history)-1].Steps)
		fmt.Fprintf(&b, "Steps under the current title (%d in all; latest %d, oldest to newest): %s\n", total, len(steps), strings.Join(steps, " → "))
	}
	if len(history) > 1 {
		from := len(history) - 4
		if from < 0 {
			from = 0
		}
		var titles []string
		for _, h := range history[from:] {
			if h.Title != "" {
				titles = append(titles, h.Title)
			}
		}
		fmt.Fprintf(&b, "Earlier titles (oldest to newest): %s\n", strings.Join(titles, " → "))
	}
	var openingLines []string
	for _, i := range opening {
		if showOpening && i < recentFrom {
			openingLines = append(openingLines, titleLine(allUsers[i], 300))
		}
	}
	if len(openingLines) > 0 {
		b.WriteString("\nHow the session started (first user messages):\n")
		for i, u := range openingLines {
			fmt.Fprintf(&b, "%d. %s\n", i+1, u)
		}
	}
	b.WriteString("\nRecent user messages (oldest to newest):\n")
	for i, u := range recentUsers {
		fmt.Fprintf(&b, "%d. %s\n", i+1, titleLine(u, 220))
	}
	if lastAssistant != "" {
		fmt.Fprintf(&b, "\nLatest assistant reply:\n%s\n", titleLine(lastAssistant, 300))
	}

	// Digest tracks substantive count + recent window so identical state never re-runs.
	h := sha256.New()
	fmt.Fprintf(h, "u=%d\n", substantive)
	for _, u := range recentUsers {
		h.Write([]byte(strutil.Clip(u, 220)))
		h.Write([]byte{'\n'})
	}
	h.Write([]byte(strutil.Clip(lastAssistant, 300)))
	digest := hex.EncodeToString(h.Sum(nil))[:16]

	return autoTitleContext{
		promptText:       b.String(),
		substantiveUsers: substantive,
		digest:           digest,
	}
}

// retitlePrompt marks a user-requested re-title (manual refresh, or the
// re-title dialog's suggestions): the CLI decides afresh instead of leaning on
// UNCHANGED, and a one-shot user guidance line leads the input.
func retitlePrompt(ctx autoTitleContext, hint string) autoTitleContext {
	var b strings.Builder
	b.WriteString("The user asked to re-title this session now.\n")
	if hint = strings.TrimSpace(hint); hint != "" {
		fmt.Fprintf(&b, "User guidance (follow it): %s\n", titleLine(hint, autoTitleHintMaxRunes))
	}
	ctx.promptText = b.String() + ctx.promptText
	return ctx
}
