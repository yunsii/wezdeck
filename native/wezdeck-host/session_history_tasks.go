package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

type historyTask struct {
	Text string `json:"text"`
	At   int64  `json:"at,omitempty"`
}

const (
	historyHeadBytes = 128 << 10
	historyTailBytes = 1 << 20
)

func historyTasks(id, path, agent string) ([]historyTask, string) {
	if agent == "agy" {
		return nil, ""
	}
	if titles := resolveSessionTitleHistory(id, path, agent); len(titles) > 1 {
		tasks := make([]historyTask, 0, len(titles))
		for _, title := range titles {
			if text := strings.TrimSpace(title.Title); text != "" {
				tasks = append(tasks, historyTask{Text: strutil.Clip(text, 140), At: title.At})
			}
		}
		if len(tasks) > 1 {
			if len(tasks) > 4 {
				tasks = tasks[len(tasks)-4:]
			}
			return tasks, "titles"
		}
	}
	return historyPromptTasks(path, agent)
}

func historyPromptTasks(path, agent string) ([]historyTask, string) {
	if agent == "agy" {
		return nil, ""
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, ""
	}
	head, _ := io.ReadAll(io.LimitReader(f, historyHeadBytes))
	if cut := bytes.LastIndexByte(head, '\n'); cut >= 0 {
		head = head[:cut+1]
	}
	tasks := parseHistoryUserTasks(head, agent)
	if info.Size() > historyHeadBytes {
		if tail, err := readTailFile(path, historyTailBytes); err == nil {
			tasks = append(tasks, parseHistoryUserTasks(tail, agent)...)
		}
	}
	unique := make([]historyTask, 0, len(tasks))
	seen := make(map[string]bool, len(tasks))
	for _, task := range tasks {
		if !seen[task.Text] {
			unique = append(unique, task)
			seen[task.Text] = true
		}
	}
	if len(unique) > 4 {
		unique = append(unique[:1], unique[len(unique)-3:]...)
	}
	if len(unique) == 0 {
		return nil, ""
	}
	return unique, "prompts"
}

func parseHistoryUserTasks(data []byte, agent string) []historyTask {
	adapter := adapterFor(agent)
	if adapter == nil {
		return nil
	}
	t := &transcript{format: agent, tools: map[string]int{}}
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 64<<10), 16<<20)
	for scanner.Scan() {
		line := scanner.Bytes()
		var head struct {
			Type    string `json:"type"`
			IsMeta  bool   `json:"isMeta"`
			Payload struct {
				Type string `json:"type"`
				Role string `json:"role"`
			} `json:"payload"`
		}
		if json.Unmarshal(line, &head) != nil || head.IsMeta {
			continue
		}
		if agent == "codex" && (head.Type != "response_item" || head.Payload.Type != "message" || head.Payload.Role != "user") {
			continue
		}
		if agent != "codex" && head.Type != "user" {
			continue
		}
		adapter.Feed(t, line)
	}
	out := make([]historyTask, 0, len(t.messages))
	for _, message := range t.messages {
		if message.Role != "user" || !isSubstantivePrompt(message.Text) {
			continue
		}
		text := strutil.Clip(strutil.FirstLine(strings.TrimSpace(message.Text)), 140)
		if text == "" {
			continue
		}
		task := historyTask{Text: text}
		if stamp, err := time.Parse(time.RFC3339Nano, message.TS); err == nil {
			task.At = stamp.UnixMilli()
		}
		out = append(out, task)
	}
	return out
}
