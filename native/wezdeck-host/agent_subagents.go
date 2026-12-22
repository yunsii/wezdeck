package main

// Claude Code subagents (Agent tool, forked skills such as /code-review) for
// the phone: while one runs, the parent's transcript shows only a launch line,
// so the session page could not tell what was happening. Claude Code keeps
// each subagent next to the parent transcript:
//
//	<projects>/<proj>/<session>/subagents/agent-<id>.meta.json  description, type, background, finished
//	<projects>/<proj>/<session>/subagents/agent-<id>.jsonl      its own transcript
//
// subagentsOf summarises them (latest tool, call count, timing) for the
// session reply's `subagents`. Cached per file size: the page polls often.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

type subagent struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"` // e.g. the skill name for a forked skill
	Description string `json:"description"`
	Type        string `json:"type"` // agentType: Explore, general-purpose, web-fetch …
	Background  bool   `json:"background"`
	// State: running | stale (not finished, but silent for a long time).
	// Finished ones are not listed: like Claude Code's own panel, a subagent
	// leaves when it is done; its report is the Agent call's result.
	State     string `json:"state"`
	Tools     int    `json:"tools"`               // tool calls so far
	LastTool  string `json:"last_tool,omitempty"` // "Bash go test ./…"
	StartedAt string `json:"started_at,omitempty"`
	ActiveAt  int64  `json:"active_at"` // ms, last write to its transcript
}

const (
	subagentStaleAfter = 30 * time.Minute
	subagentKeepStale  = 2 * time.Hour // a stale one that never finishes leaves after this
	subagentsMax       = 8
)

type subagentScan struct {
	size        int64
	interrupted bool // its last row is "[Request interrupted by user…]"
	tools       int
	lastTool    string
	started     string
}

var (
	subagentMu    sync.Mutex
	subagentCache = map[string]subagentScan{}
)

func scanSubagentTranscript(path string, size int64) subagentScan {
	subagentMu.Lock()
	if c, ok := subagentCache[path]; ok && c.size == size {
		subagentMu.Unlock()
		return c
	}
	subagentMu.Unlock()
	out := subagentScan{size: size}
	f, err := os.Open(path)
	if err != nil {
		return out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 32<<20)
	for sc.Scan() {
		line := sc.Bytes()
		if !bytes.Contains(line, []byte(`"tool_use"`)) && out.started != "" {
			continue
		}
		var row struct {
			Type      string `json:"type"`
			Timestamp string `json:"timestamp"`
			Message   struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(line, &row) != nil {
			continue
		}
		if out.started == "" {
			out.started = row.Timestamp
		}
		if row.Type != "assistant" {
			continue
		}
		var blocks []struct {
			Type  string         `json:"type"`
			Name  string         `json:"name"`
			Input map[string]any `json:"input"`
		}
		if json.Unmarshal(row.Message.Content, &blocks) != nil {
			continue
		}
		for _, b := range blocks {
			if b.Type == "tool_use" {
				out.tools++
				// toolSummary already leads with the tool name ("Bash go test …")
				summary := toolSummary(b.Name, b.Input)
				if summary == "" {
					summary = b.Name
				}
				out.lastTool = strutil.Clip(summary, 120)
			}
		}
	}
	// A subagent stopped by TaskStop or Esc never gets "finished" in its meta;
	// the interrupt row is the only end mark. Listed as stale, it hung on for
	// two hours (2026-12-22).
	if tail, err := readTailFile(path, claudeInterruptTailWindow); err == nil {
		out.interrupted = lastClaudeInterrupt(tail, true) != 0
	}
	subagentMu.Lock()
	subagentCache[path] = out
	subagentMu.Unlock()
	return out
}

// subagentsOf lists the subagents of the Claude session whose transcript is
// at path: running ones first, then stale ones (silent, never finished)
// within subagentKeepStale, each group in launch order. Finished ones are
// left out. Launch order, not the last write: sorted by activity the rows
// swapped places every time another subagent called a tool (2026-12-05).
func subagentsOf(path string) []subagent {
	dir := filepath.Join(strings.TrimSuffix(path, ".jsonl"), "subagents")
	metas, _ := filepath.Glob(filepath.Join(dir, "agent-*.meta.json"))
	out := []subagent{}
	launched := map[string]time.Time{}
	now := time.Now()
	for _, m := range metas {
		data, err := os.ReadFile(m)
		if err != nil {
			continue
		}
		var meta struct {
			AgentType    string `json:"agentType"`
			Description  string `json:"description"`
			Name         string `json:"name"`
			RequestShape string `json:"requestShape"`
			Finished     bool   `json:"finished"`
		}
		if json.Unmarshal(data, &meta) != nil {
			continue
		}
		id := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(m), "agent-"), ".meta.json")
		transcript := filepath.Join(dir, "agent-"+id+".jsonl")
		active := time.Time{}
		var scan subagentScan
		if info, err := os.Stat(transcript); err == nil {
			active = info.ModTime()
			scan = scanSubagentTranscript(transcript, info.Size())
		} else if info, err := os.Stat(m); err == nil {
			active = info.ModTime()
		}
		if meta.Finished || scan.interrupted {
			continue
		}
		// the transcript's first row, else the meta file (written at launch)
		start, err := time.Parse(time.RFC3339Nano, scan.started)
		if err != nil {
			if info, statErr := os.Stat(m); statErr == nil {
				start = info.ModTime()
			}
		}
		launched[id] = start
		state := "running"
		if now.Sub(active) > subagentStaleAfter {
			state = "stale"
		}
		if state == "stale" && now.Sub(active) > subagentKeepStale {
			continue
		}
		out = append(out, subagent{
			ID: id, Name: meta.Name, Description: strutil.Clip(meta.Description, 120), Type: meta.AgentType,
			Background: meta.RequestShape == "background", State: state,
			Tools: scan.tools, LastTool: scan.lastTool, StartedAt: scan.started,
			ActiveAt: active.UnixMilli(),
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].State == "running") != (out[j].State == "running") {
			return out[i].State == "running"
		}
		a, b := launched[out[i].ID], launched[out[j].ID]
		if !a.Equal(b) {
			return a.Before(b)
		}
		return out[i].ID < out[j].ID
	})
	if len(out) > subagentsMax {
		out = out[:subagentsMax]
	}
	return out
}
