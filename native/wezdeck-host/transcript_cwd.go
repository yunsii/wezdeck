package main

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
)

var transcriptCwdPattern = regexp.MustCompile(`"cwd"\s*:\s*"((?:\\.|[^"\\])*)"`)

// transcriptCwd keeps archived sessions visible after a WSL restart removed
// their tmux panes. Codex and Claude both record cwd near the transcript head.
//
// A Claude transcript lives in a folder named after its directory. A copied
// one (session_fork.go) opens with lines from where it was copied, so a first
// line that does not fit the folder gives way to the first that does.
func transcriptCwd(path string) string {
	first := firstTranscriptCwd(path)
	folder := filepath.Dir(path)
	if first == "" || filepath.Base(filepath.Dir(folder)) != "projects" ||
		nonAlnum.ReplaceAllString(first, "-") == filepath.Base(folder) {
		return first
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return first
	}
	field, last := []byte(`"cwd":"`), ""
	for {
		at := bytes.Index(body, field)
		if at < 0 {
			return first
		}
		body = body[at+len(field):]
		end := bytes.IndexByte(body, '"')
		if end < 0 {
			return first
		}
		raw := string(body[:end])
		if raw == last {
			continue
		}
		last = raw
		if value, err := strconv.Unquote(`"` + raw + `"`); err == nil &&
			nonAlnum.ReplaceAllString(value, "-") == filepath.Base(folder) {
			return value
		}
	}
}

func firstTranscriptCwd(path string) string {
	if path == "" {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 128*1024))
	if err != nil {
		return ""
	}
	m := transcriptCwdPattern.FindSubmatch(b)
	if len(m) != 2 {
		return ""
	}
	value, err := strconv.Unquote(`"` + string(m[1]) + `"`)
	if err != nil {
		return ""
	}
	return value
}
