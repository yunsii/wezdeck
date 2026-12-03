package main

// `session.history {id}` lists earlier conversations of the same agent profile
// and checkout. The current pane remains available when one is resumed.

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

const historyMax = 30

type historyItem struct {
	ID          string        `json:"id"`
	Title       string        `json:"title,omitempty"`
	Prompt      string        `json:"prompt,omitempty"` // first human message
	At          int64         `json:"at"`               // last turn (ms)
	Open        bool          `json:"open,omitempty"`   // listed right now (a pane runs it)
	CanSwitch   bool          `json:"can_switch"`
	Unavailable string        `json:"unavailable,omitempty"`
	Tasks       []historyTask `json:"tasks,omitempty"`
	TaskSource  string        `json:"task_source,omitempty"`
}

var nonAlnum = regexp.MustCompile(`[^A-Za-z0-9]`)

func sessionHistory(args json.RawMessage) (any, error) {
	var a struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(args, &a) != nil || !attention.SessionIDPattern.MatchString(a.ID) {
		return nil, errors.New("invalid session id")
	}
	live, err := liveSessions()
	if err != nil {
		return nil, err
	}
	e, ok := live[a.ID]
	if !ok {
		return nil, errors.New("session not found (ended or not tracked)")
	}
	_, cwd, _, _, profile, alive := paneState(e)
	if !alive || cwd == "" {
		return nil, errors.New("session pane is unavailable")
	}
	_, recent, err := attention.Read()
	if err != nil {
		return nil, err
	}
	return map[string]any{"v": 1, "ok": true,
		"sessions": historyForWorktree(e, cwd, profile, live, recent)}, nil
}

func projectHistory(dir, current string, live map[string]attention.Entry) []historyItem {
	paths, _ := filepath.Glob(filepath.Join(dir, "*.jsonl"))
	items := []historyItem{}
	for _, path := range paths {
		id := strings.TrimSuffix(filepath.Base(path), ".jsonl")
		if id == current || !attention.SessionIDPattern.MatchString(id) {
			continue
		}
		prompt := firstClaudePrompt(path)
		if prompt == "" {
			continue // never got a human message: nothing to resume
		}
		at := lastTurnAt(path, "claude")
		if at == 0 {
			if info, err := os.Stat(path); err == nil {
				at = info.ModTime().UnixMilli()
			}
		}
		_, open := live[id]
		items = append(items, historyItem{ID: id, Title: lastClaudeAITitle(path), Prompt: prompt, At: at, Open: open})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].At > items[j].At })
	if len(items) > historyMax {
		items = items[:historyMax]
	}
	return items
}

// firstClaudePrompt: the first thing a human typed (not a command, not
// harness text), from the head of the file.
func firstClaudePrompt(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64<<10), 4<<20)
	for n := 0; n < 400 && scanner.Scan(); n++ {
		var line struct {
			Type    string `json:"type"`
			IsMeta  bool   `json:"isMeta"`
			Message struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(scanner.Bytes(), &line) != nil || line.Type != "user" || line.IsMeta {
			continue
		}
		var text string
		if json.Unmarshal(line.Message.Content, &text) != nil {
			var blocks []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			}
			_ = json.Unmarshal(line.Message.Content, &blocks)
			for _, b := range blocks {
				if b.Type == "text" {
					text = b.Text
					break
				}
			}
		}
		text = strings.TrimSpace(unwrapPasted(text))
		if text != "" && !strings.HasPrefix(text, "<") {
			return strutil.Clip(text, 160)
		}
	}
	return ""
}
