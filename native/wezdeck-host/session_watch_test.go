package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestSessionWatchSeesTranscriptGrowth(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.jsonl")
	status := filepath.Join(dir, "attention.json")
	if err := os.WriteFile(path, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(status, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	w := &sessionWatcher{items: map[string]*watchedSession{}}
	now := time.Now()
	w.touch("a", []string{path}, now)
	w.touch("b", nil, now) // no transcript yet: status only
	// the first scan seeds the status mark: no change reported
	if changed, any := w.scan(now, status); len(changed) != 0 || any {
		t.Fatalf("first scan: %v %v", changed, any)
	}
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	_, _ = f.WriteString("{\"x\":1}\n")
	_ = f.Close()
	now = now.Add(sessionWatchTick)
	if changed, _ := w.scan(now, status); !slices.Equal(changed, []string{"a"}) {
		t.Fatalf("after append: %v", changed)
	}
	// nothing new: nothing reported
	now = now.Add(sessionWatchTick)
	if changed, _ := w.scan(now, status); len(changed) != 0 {
		t.Fatalf("unchanged: %v", changed)
	}
	// a status change (after the status tick) reaches every watched page
	if err := os.WriteFile(status, []byte(`{"entries":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	now = now.Add(sessionWatchStatusTick)
	if _, any := w.scan(now, status); !any {
		t.Fatal("status change not reported")
	}
}

func TestSessionWatchDropsUnaskedSessions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.jsonl")
	_ = os.WriteFile(path, []byte("{}\n"), 0o644)
	w := &sessionWatcher{items: map[string]*watchedSession{}}
	now := time.Now()
	w.touch("a", []string{path}, now)
	_ = os.WriteFile(path, []byte("{}\n{}\n"), 0o644)
	if changed, _ := w.scan(now.Add(sessionWatchIdle+time.Second), ""); len(changed) != 0 || len(w.items) != 0 {
		t.Fatalf("idle session kept: %v %d", changed, len(w.items))
	}
}

func TestSessionWatchRebasesOnANewPath(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "a.jsonl"), filepath.Join(dir, "b.jsonl")
	_ = os.WriteFile(a, []byte("{}\n"), 0o644)
	_ = os.WriteFile(b, []byte("{}\n{}\n"), 0o644)
	w := &sessionWatcher{items: map[string]*watchedSession{}}
	now := time.Now()
	w.touch("s", []string{a}, now)
	// the session's chat moved to another transcript (/new): its mark is
	// taken anew, not reported as a change of the old one
	w.touch("s", []string{b}, now)
	if changed, _ := w.scan(now, ""); len(changed) != 0 {
		t.Fatalf("new path reported: %v", changed)
	}
}

func TestSessionWatchSeesAStreamFileAppear(t *testing.T) {
	dir := t.TempDir()
	transcript, stream := filepath.Join(dir, "a.jsonl"), filepath.Join(dir, "stream", "a.jsonl")
	_ = os.WriteFile(transcript, []byte("{}\n"), 0o644)
	w := &sessionWatcher{items: map[string]*watchedSession{}}
	now := time.Now()
	w.touch("a", []string{transcript, stream}, now)
	if changed, _ := w.scan(now, ""); len(changed) != 0 {
		t.Fatalf("nothing changed yet: %v", changed)
	}
	// the reply starts streaming: its file did not exist when the page asked
	_ = os.MkdirAll(filepath.Dir(stream), 0o755)
	_ = os.WriteFile(stream, []byte("{}\n"), 0o644)
	if changed, _ := w.scan(now, ""); len(changed) != 1 || changed[0] != "a" {
		t.Fatalf("stream batch not reported: %v", changed)
	}
}
