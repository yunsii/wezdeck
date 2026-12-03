// Package strutil: the small string helpers every reader of agent
// transcripts and RPC args shares (clip for a phone, first line, the first
// non-empty string or number among several argument names).
package strutil

import (
	"fmt"
	"strings"
)

// MapString: the first non-empty string among keys.
func MapString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok && v != "" {
			return v
		}
	}
	return ""
}

// Clip: s trimmed, at most n runes (… marks a cut).
func Clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len([]rune(s)) <= n {
		return s
	}
	return string([]rune(s)[:n]) + "…"
}

// ClipLines: at most `lines` lines, then how many were left out.
func ClipLines(s string, lines int) string {
	parts := strings.Split(s, "\n")
	if len(parts) <= lines {
		return s
	}
	return strings.Join(parts[:lines], "\n") + fmt.Sprintf("\n… (+%d lines)", len(parts)-lines)
}

// MapInt: the first number among keys (JSON float64 or int).
func MapInt(m map[string]any, keys ...string) (int, bool) {
	for _, k := range keys {
		switch v := m[k].(type) {
		case float64:
			return int(v), true
		case int:
			return v, true
		}
	}
	return 0, false
}

// FirstLine: the first line of s, trimmed.
func FirstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return strings.TrimSpace(s[:i])
	}
	return s
}
