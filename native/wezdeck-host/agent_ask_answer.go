package main

// A whole answer to an agent's question tool in one write (Claude
// AskUserQuestion, Grok ask_user_question, Agy ask_question): the phone
// fills the question card as a local form and compiles it into steps
// (web/src/features/ask-keys.ts buildAskSteps, after Orca's
// buildAskAnswerKeys); the host only checks and paces them. Keys are the
// session's dialog's own (askStepKeys); text is pasted into the focused row
// (Type something / Write-in / Grok's answer field / Claude preview notes),
// one line, no Enter.

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type askStep struct {
	Key  string `json:"key,omitempty"`
	Text string `json:"text,omitempty"`
}

// keys an answer may press, per agent dialog:
//   - Claude: ≤ 4 options, so rows 1–5 (5 = Type something; 6 = Chat about
//     this leaves the dialog), Tab to Next on a multi-select list, n for a
//     preview note, Right on the review page;
//   - Grok: rows 1–9, z = Type your answer here, Escape leaves the text
//     field (keeping the text), Right to the next question;
//   - Agy: rows 1–9 (options + 1 = Write-in), Right to the next question.
var askStepKeys = map[string]map[string]bool{
	"claude": keySet("1", "2", "3", "4", "5", "Enter", "Tab", "Right", "n"),
	"grok":   keySet("1", "2", "3", "4", "5", "6", "7", "8", "9", "z", "Enter", "Escape", "Right"),
	"agy":    keySet("1", "2", "3", "4", "5", "6", "7", "8", "9", "Enter", "Right"),
}

func keySet(keys ...string) map[string]bool {
	out := make(map[string]bool, len(keys))
	for _, k := range keys {
		out[k] = true
	}
	return out
}

// askAgentKeys: the session's dialog keys; other families compile as
// Claude on the phone (ask-keys.ts askAgent), so they get Claude's set
func askAgentKeys(family string) map[string]bool {
	if family == "grok.real" {
		family = "grok"
	}
	if keys, ok := askStepKeys[family]; ok {
		return keys
	}
	return askStepKeys["claude"]
}

// ≤ 4 questions × (4 toggles + digit, text, Tab, Enter) + the submit Enter
const maxAskSteps = 40

// each step renders before the next: Claude reads the focused row on its
// next frame (scripts/dev/ask-replay.py plays them at the same gap)
const askStepGap = 150 * time.Millisecond

// checkAskSteps validates and normalises an answer's steps against the
// session agent's dialog keys; nil = none. A pasted newline stays in the
// answer as a stray character, so line breaks become spaces.
func checkAskSteps(family string, steps []askStep) ([]askStep, error) {
	if len(steps) == 0 {
		return nil, nil
	}
	if len(steps) > maxAskSteps {
		return nil, errors.New("answer has too many steps")
	}
	keys := askAgentKeys(family)
	out := make([]askStep, 0, len(steps))
	for _, s := range steps {
		switch {
		case s.Key != "" && s.Text == "":
			if !keys[s.Key] {
				return nil, errors.New("key not allowed in an answer")
			}
		case s.Text != "" && s.Key == "":
			s.Text = strings.Join(strings.Fields(pasteSafe(s.Text)), " ")
			if s.Text == "" || utf8.RuneCountInString(s.Text) > 2000 {
				return nil, errors.New("typed answer must be 1–2000 characters")
			}
		default:
			return nil, errors.New("each step is one key or one text")
		}
		out = append(out, s)
	}
	return out, nil
}

func sendAskSteps(e attention.Entry, steps []askStep) error {
	for i, s := range steps {
		if i > 0 {
			time.Sleep(askStepGap)
		}
		if s.Text != "" {
			if err := pasteIntoPane(e.TmuxSocket, e.TmuxPane, s.Text, false); err != nil {
				return err
			}
			continue
		}
		if _, err := sendSessionKey(e, s.Key); err != nil {
			return err
		}
	}
	return nil
}
