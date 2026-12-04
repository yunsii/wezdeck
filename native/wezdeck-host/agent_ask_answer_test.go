package main

import (
	"strings"
	"testing"
)

func TestCheckAskSteps(t *testing.T) {
	got, err := checkAskSteps("claude", []askStep{
		{Key: "1"}, {Key: "3"}, {Text: "  香蕉\r\nbanana\t \x1b[31m "}, {Key: "Tab"}, {Key: "Enter"},
		{Key: "2"}, {Key: "n"}, {Text: "宽一点"}, {Key: "Enter"}, {Key: "Right"},
	})
	if err != nil || len(got) != 10 || got[2].Text != "香蕉 banana [31m" {
		t.Fatalf("got %+v, %v", got, err)
	}
	if steps, err := checkAskSteps("claude", nil); steps != nil || err != nil {
		t.Fatalf("no steps: %+v, %v", steps, err)
	}
	many := make([]askStep, maxAskSteps+1)
	for i := range many {
		many[i] = askStep{Key: "Tab"}
	}
	for name, steps := range map[string][]askStep{
		"chat row":  {{Key: "6"}},      // "Chat about this" leaves the dialog
		"interrupt": {{Key: "C-c"}},    // only the dialog's own keys
		"escape":    {{Key: "Escape"}}, // cancel is its own write
		"both":      {{Key: "1", Text: "x"}},
		"neither":   {{}},
		"blank":     {{Text: " \n\t "}},
		"long":      {{Text: strings.Repeat("字", 2001)}},
		"too many":  many,
	} {
		if _, err := checkAskSteps("claude", steps); err == nil {
			t.Errorf("%s: must fail", name)
		}
	}
}

func TestCheckAskStepsPerAgent(t *testing.T) {
	for _, c := range []struct {
		family string
		steps  []askStep
		ok     bool
	}{
		// Grok: z = the answer field, Escape leaves it, rows to 9
		{"grok", []askStep{{Key: "8"}, {Key: "z"}, {Text: "x"}, {Key: "Escape"}, {Key: "Right"}, {Key: "Enter"}}, true},
		{"grok.real", []askStep{{Key: "z"}, {Text: "x"}, {Key: "Enter"}}, true},
		{"grok", []askStep{{Key: "Tab"}}, false},
		{"grok", []askStep{{Key: "C-c"}}, false},
		// Agy: rows to 9 (Write-in = options + 1), no Escape (it drops text)
		{"agy", []askStep{{Key: "9"}, {Key: "Right"}, {Key: "Enter"}}, true},
		{"agy", []askStep{{Key: "Escape"}}, false},
		{"agy", []askStep{{Key: "z"}}, false},
		// Claude: 6 = Chat about this, Escape cancels
		{"claude", []askStep{{Key: "6"}}, false},
		{"claude", []askStep{{Key: "z"}}, false},
		// unknown families get Claude's keys, as the phone compiles them
		{"codex", []askStep{{Key: "5"}, {Text: "x"}, {Key: "Enter"}}, true},
		{"", []askStep{{Key: "9"}}, false},
	} {
		_, err := checkAskSteps(c.family, c.steps)
		if (err == nil) != c.ok {
			t.Errorf("%s %+v: err=%v, want ok=%v", c.family, c.steps, err, c.ok)
		}
	}
}
