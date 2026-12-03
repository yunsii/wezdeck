package strutil

import "testing"

func TestClip(t *testing.T) {
	if got := Clip("  你好世界  ", 2); got != "你好…" {
		t.Fatalf("%q", got)
	}
	if got := Clip(" short ", 10); got != "short" {
		t.Fatalf("%q", got)
	}
}

func TestClipLines(t *testing.T) {
	if got := ClipLines("a\nb\nc\nd", 2); got != "a\nb\n… (+2 lines)" {
		t.Fatalf("%q", got)
	}
	if got := ClipLines("a\nb", 2); got != "a\nb" {
		t.Fatalf("%q", got)
	}
}

func TestFirstLine(t *testing.T) {
	if got := FirstLine("\n  head  \nbody"); got != "head" {
		t.Fatalf("%q", got)
	}
}

func TestMapStringAndInt(t *testing.T) {
	m := map[string]any{"a": "", "b": "x", "n": float64(3), "i": 4, "s": "5"}
	if got := MapString(m, "missing", "a", "b"); got != "x" {
		t.Fatalf("%q", got)
	}
	if n, ok := MapInt(m, "s", "n"); !ok || n != 3 {
		t.Fatalf("%d %t", n, ok)
	}
	if n, ok := MapInt(m, "i"); !ok || n != 4 {
		t.Fatalf("%d %t", n, ok)
	}
	if _, ok := MapInt(m, "s"); ok {
		t.Fatal("a string is not a number")
	}
}
