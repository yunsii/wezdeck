package main

import (
	"strings"
	"testing"
)

func TestCheckAskSteps(t *testing.T) {
	got, err := checkAskSteps([]askStep{
		{Key: "1"}, {Key: "3"}, {Text: "  香蕉\r\nbanana\t \x1b[31m "}, {Key: "Tab"}, {Key: "Enter"},
		{Key: "2"}, {Key: "n"}, {Text: "宽一点"}, {Key: "Enter"}, {Key: "Right"},
	})
	if err != nil || len(got) != 10 || got[2].Text != "香蕉 banana [31m" {
		t.Fatalf("got %+v, %v", got, err)
	}
	if steps, err := checkAskSteps(nil); steps != nil || err != nil {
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
		if _, err := checkAskSteps(steps); err == nil {
			t.Errorf("%s: must fail", name)
		}
	}
}
