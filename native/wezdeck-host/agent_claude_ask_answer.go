package main

// A whole Claude AskUserQuestion answer in one write: the phone fills the
// question card as a local form and compiles it into steps
// (web/src/features/claude-ask-keys.ts buildClaudeAskSteps, after Orca's
// buildAskAnswerKeys); the host only checks and paces them. Keys are the
// dialog's own (digits, Tab, Enter, Right, n for preview notes); text is
// pasted into the focused row (Type something / notes), one line, no Enter.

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

// keys an answer may press: AskUserQuestion has ≤ 4 options, so rows 1–5
// (5 = Type something), 6 = Chat about this is left out
var askStepKeys = map[string]bool{
	"1": true, "2": true, "3": true, "4": true, "5": true,
	"Enter": true, "Tab": true, "Right": true, "n": true,
}

// ≤ 4 questions × (4 toggles + digit, text, Tab, Enter) + the submit Enter
const maxAskSteps = 40

// each step renders before the next: Claude reads the focused row on its
// next frame (claude-ask-keys.ts SETTLE_MS)
const askStepGap = 150 * time.Millisecond

// checkAskSteps validates and normalises an answer's steps; nil = none.
// A pasted newline stays in Claude's answer as a stray character, so line
// breaks become spaces.
func checkAskSteps(steps []askStep) ([]askStep, error) {
	if len(steps) == 0 {
		return nil, nil
	}
	if len(steps) > maxAskSteps {
		return nil, errors.New("answer has too many steps")
	}
	out := make([]askStep, 0, len(steps))
	for _, s := range steps {
		switch {
		case s.Key != "" && s.Text == "":
			if !askStepKeys[s.Key] {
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
