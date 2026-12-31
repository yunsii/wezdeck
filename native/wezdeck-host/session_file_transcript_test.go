package main

import (
	"bytes"
	"errors"
	"image/color"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTranscriptReadImageByPath(t *testing.T) {
	old, oldRaw := pngB64(t, color.RGBA{255, 0, 0, 255})
	newer, newerRaw := pngB64(t, color.RGBA{0, 0, 255, 255})
	other, _ := pngB64(t, color.RGBA{0, 255, 0, 255})
	img := func(d string) string {
		return `{"type":"image","source":{"type":"base64","media_type":"image/png","data":"` + d + `"}}`
	}
	read := func(id, path string) string {
		return `{"type":"assistant","timestamp":"t","message":{"id":"a-` + id + `","content":[{"type":"tool_use","id":"` + id + `","name":"Read","input":{"file_path":"` + path + `"}}]}}`
	}
	result := func(id, data string) string {
		return `{"type":"user","timestamp":"t","message":{"content":[{"type":"tool_result","tool_use_id":"` + id + `","content":[` + img(data) + `]}]}}`
	}
	shot := "/tmp/claude-1000/s/abc/scratchpad/shot.png"
	lines := []string{
		read("r1", shot), result("r1", old),
		read("r2", "/tmp/claude-1000/s/abc/scratchpad/other.png"), result("r2", other),
		// the same path Read again (a retake): the newest copy wins
		read("r3", shot), result("r3", newer),
		// a Read with a text-only result: no image, no match
		read("r4", "/tmp/claude-1000/s/abc/scratchpad/notes.png"),
		`{"type":"user","timestamp":"t","message":{"content":[{"type":"tool_result","tool_use_id":"r4","content":"text only"}]}}`,
	}
	path := filepath.Join(t.TempDir(), "s.jsonl")
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	got, mime, err := transcriptReadImage(path, shot)
	if err != nil || mime != "image/png" || !bytes.Equal(got, newerRaw) {
		t.Fatalf("newest Read: err=%v mime=%s newest=%t oldest=%t", err, mime, bytes.Equal(got, newerRaw), bytes.Equal(got, oldRaw))
	}
	for _, miss := range []string{
		"/tmp/claude-1000/s/abc/scratchpad/notes.png", // Read, but no image came back
		"/tmp/claude-1000/s/abc/scratchpad/never.png", // never Read
		"/tmp/claude-1000/s/abc/scratchpad",           // a prefix of a Read path
	} {
		if _, _, err := transcriptReadImage(path, miss); err == nil {
			t.Fatalf("%s: must not resolve", miss)
		}
	}
}

func TestSessionFileFallbackErr(t *testing.T) {
	for msg, want := range map[string]bool{
		"file is outside this session's allowed scope": true,
		"file not found": true,
		"refused to read a secret or credential file": false,
		"image too large to preview":                  false,
	} {
		if got := sessionFileFallbackErr(errors.New(msg)); got != want {
			t.Fatalf("%q: got %t want %t", msg, got, want)
		}
	}
	if sessionFileFallbackErr(nil) {
		t.Fatal("nil error must not fall back")
	}
}
