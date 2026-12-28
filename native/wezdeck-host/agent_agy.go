package main

// Antigravity CLI writes one JSONL step per user input, model response and
// tool phase under brain/<conversation-id>/.system_generated/logs/.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

type agyAdapter struct{}

func (agyAdapter) Name() string { return "agy" }
func (agyAdapter) Locate(home, id string) string {
	path := filepath.Join(home, ".gemini", "antigravity-cli", "brain", id,
		".system_generated", "logs", "transcript_full.jsonl")
	if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
		return path
	}
	return ""
}
func (agyAdapter) Feed(t *transcript, raw []byte) { t.feedAgy(raw) }
func (agyAdapter) ToolKind(name string, input map[string]any) string {
	return toolKindByName(agyToolKinds, name, input)
}
func (agyAdapter) Capabilities() agentCaps {
	return agentCaps{Usage: "transcript", MidTurnInput: "queue", Title: true}
}
func (agyAdapter) AccountLimits(model string) *accountLimits { return agyAccountLimits(model) }
func (agyAdapter) ApplySessionStatus(sessionID string, usage *sessionUsage) {
	if size := agyContextSize(sessionID); size > 0 {
		usage.ContextLimit = size
	}
}

var agyToolKinds = map[string]string{
	"run_command": toolKindCommand, "manage_task": toolKindCommand,
	"view_file": toolKindRead, "read_file": toolKindRead,
	"write_file": toolKindWrite, "write_to_file": toolKindWrite,
	"edit_file": toolKindEdit, "replace_file_content": toolKindEdit,
	"multi_replace_file_content": toolKindEdit,
	"grep_search":                toolKindSearch, "find_by_name": toolKindSearch, "list_dir": toolKindSearch,
	"search_web": toolKindWeb, "read_url_content": toolKindWeb,
	"invoke_subagent": toolKindTask, "define_subagent": toolKindTask,
	"manage_subagents": toolKindTask, "send_message": toolKindTask,
	"schedule": toolKindTask, "run_workflow": toolKindTask, "swarm": toolKindTask,
	"update_steps": toolKindTodo,
	"ask_question": toolKindAsk,
}

var (
	agyUserRequestRe = regexp.MustCompile(`(?s)<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>`)
	agySettingsRe    = regexp.MustCompile(`(?s)<USER_SETTINGS_CHANGE>\s*(.*?)\s*</USER_SETTINGS_CHANGE>`)
	agyMetaBlocksRe  = regexp.MustCompile(`(?s)<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|MEMORY)>.*?</(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|MEMORY)>`)
	agyModeChangeRe  = regexp.MustCompile("(?i)`(?:Agent Mode|Execution Mode|Permission Mode|Mode)`\\s+from\\s+.+?\\s+to\\s+([^.\\n]+)")
)

// unwrapAgyUserInput extracts the human prompt from Agy's <USER_REQUEST> wrapper
// and strips injected metadata/settings blocks.
func unwrapAgyUserInput(raw string) string {
	if m := agyUserRequestRe.FindStringSubmatch(raw); len(m) == 2 {
		return strings.TrimSpace(m[1])
	}
	cleaned := agyMetaBlocksRe.ReplaceAllString(raw, "")
	return strings.TrimSpace(cleaned)
}

// extractAgyModeChange reads an in-session mode toggle from <USER_SETTINGS_CHANGE>.
func extractAgyModeChange(raw string) string {
	for _, block := range agySettingsRe.FindAllStringSubmatch(raw, -1) {
		if len(block) < 2 {
			continue
		}
		if m := agyModeChangeRe.FindStringSubmatch(block[1]); len(m) == 2 {
			if norm := normalizeAgyMode(m[1]); norm != "" {
				return norm
			}
		}
	}
	return ""
}

// cleanAgyToolResult drops Agy's repetitive leading Created At / Completed At
// timestamp lines so the expanded tool result starts with actual output.
func cleanAgyToolResult(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	lines := strings.Split(s, "\n")
	i := 0
	for i < len(lines) {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "" || strings.HasPrefix(trimmed, "Created At:") || strings.HasPrefix(trimmed, "Completed At:") {
			i++
			continue
		}
		break
	}
	return strings.TrimSpace(strings.Join(lines[i:], "\n"))
}

func (agyAdapter) Title(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 16<<10), 1<<20)
	for scanner.Scan() {
		var row struct {
			Type    string `json:"type"`
			Content string `json:"content"`
		}
		if json.Unmarshal(scanner.Bytes(), &row) == nil && row.Type == "USER_INPUT" {
			if text := unwrapAgyUserInput(row.Content); text != "" {
				return strutil.Clip(text, 80)
			}
		}
	}
	return ""
}

func (t *transcript) settleAgyPending() {
	for _, idx := range t.agyPending {
		if idx >= 0 && idx < len(t.messages) {
			t.messages[idx].Pending = false
			t.messages[idx].rawInput = nil
		}
	}
	t.agyPending = nil
}

func (t *transcript) feedAgy(raw []byte) {
	var row struct {
		Type            string `json:"type"`
		Status          string `json:"status"`
		Content         string `json:"content"`
		Thinking        string `json:"thinking"`
		CreatedAt       string `json:"created_at"`
		Model           string `json:"model"`
		InputTokens     int    `json:"input_tokens"`
		CacheReadTokens int    `json:"cache_read_tokens"`
		OutputTokens    int    `json:"output_tokens"`
		ToolCalls       []struct {
			Name string         `json:"name"`
			Args map[string]any `json:"args"`
		} `json:"tool_calls"`
	}
	if json.Unmarshal(raw, &row) != nil {
		return
	}
	t.advanceAgyStep(row.Type, row.CreatedAt)
	switch row.Type {
	case "USER_INPUT":
		t.settleAgyPending()
		if t.steps != nil {
			t.steps.userNext = true
		}
		if mode := extractAgyModeChange(row.Content); mode != "" {
			t.mode = mode
			t.modeAt = parseTranscriptTimeMS(row.CreatedAt)
		}
		if text := unwrapAgyUserInput(row.Content); text != "" {
			t.messages = append(t.messages, chatMessage{Role: "user", Text: strutil.Clip(text, 8000), TS: row.CreatedAt})
		}
	case "PLANNER_RESPONSE":
		t.settleAgyPending()
		if thought := strings.TrimSpace(row.Thinking); thought != "" {
			t.messages = append(t.messages, chatMessage{
				Role: "system", Kind: "thought",
				Text: strutil.Clip(strutil.FirstLine(thought), 160), Body: strutil.Clip(thought, 4000), TS: row.CreatedAt,
			})
		}
		if text := strings.TrimSpace(row.Content); text != "" {
			t.messages = append(t.messages, chatMessage{Role: "assistant", Text: strutil.Clip(text, 8000), TS: row.CreatedAt})
		}
		var artifacts []chatMessage
		for _, call := range row.ToolCalls {
			if call.Name == "update_steps" {
				t.setAgySteps(call.Args, parseTranscriptTimeMS(row.CreatedAt))
			}
			args, err := json.Marshal(call.Args)
			if err == nil {
				t.addTool("", call.Name, string(args), row.CreatedAt)
				idx := len(t.messages) - 1
				t.messages[idx].Pending = true
				t.agyPending = append(t.agyPending, idx)
			}
			if art, ok := agyArtifactMessage(call.Name, call.Args, row.CreatedAt); ok {
				artifacts = append(artifacts, art)
			}
		}
		if len(artifacts) > 0 {
			t.messages = append(t.messages, artifacts...)
		}
		if row.Model != "" {
			t.usage.Model = row.Model
		}
		t.usage.Turns++
		t.usage.Context = row.InputTokens + row.CacheReadTokens
		t.usage.Input += row.InputTokens
		t.usage.CacheRead += row.CacheReadTokens
		t.usage.Output += row.OutputTokens
		t.markAgyStepOpen(row.CreatedAt, row.OutputTokens, len(row.ToolCalls))
	case "GENERIC":
		if len(t.agyPending) > 0 {
			idx := t.agyPending[0]
			t.agyPending = t.agyPending[1:]
			if idx >= 0 && idx < len(t.messages) {
				if out := cleanAgyToolResult(row.Content); out != "" {
					t.messages[idx].Result = strutil.ClipLines(strutil.Clip(out, 3000), 40)
				}
				t.messages[idx].Pending = false
				t.messages[idx].rawInput = nil
				if row.Status == "RUNNING" {
					t.trackAgyTask(idx, row.Content, row.CreatedAt)
				}
			}
		}
	case "SYSTEM_MESSAGE":
		t.endAgyTasks(row.Content)
	}
}

func agyArtifactMessage(name string, input map[string]any, ts string) (chatMessage, bool) {
	switch name {
	case "write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content":
	default:
		return chatMessage{}, false
	}
	meta, ok := input["ArtifactMetadata"].(map[string]any)
	if !ok || meta["UserFacing"] != true {
		return chatMessage{}, false
	}
	path := toolFile(input)
	if path == "" {
		return chatMessage{}, false
	}
	return chatMessage{
		Role: "system",
		Kind: "artifact",
		Text: filepath.Base(path),
		Body: strutil.Clip(strutil.MapString(meta, "Summary"), 600),
		File: path,
		TS:   ts,
	}, true
}

func agyToolSummary(name string, input map[string]any) string {
	switch name {
	case "read_file", "view_file":
		path := toolFile(input)
		if path == "" {
			return ""
		}
		start, hasStart := strutil.MapInt(input, "StartLine", "start_line")
		end, hasEnd := strutil.MapInt(input, "EndLine", "end_line")
		switch {
		case hasStart && hasEnd:
			path = fmt.Sprintf("%s:%d-%d", path, start, end)
		case hasStart:
			path = fmt.Sprintf("%s:%d+", path, start)
		case hasEnd:
			path = fmt.Sprintf("%s:1-%d", path, end)
		}
		if off, ok := strutil.MapInt(input, "ByteOffset", "byte_offset"); ok && off > 0 {
			path = fmt.Sprintf("%s @%dB", path, off)
		}
		return strutil.Clip(name+" "+path, 160)
	case "run_command":
		summary := strutil.FirstLine(strutil.MapString(input, "toolSummary", "description"))
		cmd := strutil.FirstLine(strutil.MapString(input, "CommandLine", "command", "cmd"))
		var target string
		switch {
		case summary != "" && cmd != "":
			target = summary + " · " + cmd
		case summary != "":
			target = summary
		case cmd != "":
			target = cmd
		default:
			return ""
		}
		if input["BypassSandbox"] == true {
			target = "[unsandboxed] " + target
		}
		return strutil.Clip(name+" "+target, 160)
	case "search_web":
		q := strutil.FirstLine(strutil.MapString(input, "query", "Query"))
		if q == "" {
			return ""
		}
		if dom := strutil.MapString(input, "domain", "Domain"); dom != "" {
			q += " (" + dom + ")"
		}
		return strutil.Clip(name+" "+q, 160)
	case "invoke_subagent":
		role := strutil.MapString(input, "Role")
		kind := strutil.MapString(input, "TypeName")
		switch {
		case role != "" && kind != "":
			return strutil.Clip(fmt.Sprintf("%s %s (%s)", name, role, kind), 160)
		case role != "":
			return strutil.Clip(name+" "+role, 160)
		case kind != "":
			return strutil.Clip(name+" "+kind, 160)
		}
	case "update_steps":
		steps, _ := input["steps"].([]any)
		if len(steps) == 0 {
			return ""
		}
		done, active := 0, ""
		for _, raw := range steps {
			m, _ := raw.(map[string]any)
			switch strutil.MapString(m, "status") {
			case "done":
				done++
			case "in_progress":
				if active == "" {
					active = strutil.MapString(m, "title")
				}
			}
		}
		label := fmt.Sprintf("%d/%d", done, len(steps))
		if active != "" {
			label += " · " + active
		}
		return strutil.Clip(name+" "+label, 160)
	case "manage_task", "manage_subagents":
		action := strutil.MapString(input, "Action")
		target := strutil.MapString(input, "TaskId")
		if action != "" {
			if target != "" {
				return strutil.Clip(name+" "+action+" "+target, 160)
			}
			return strutil.Clip(name+" "+action, 160)
		}
	case "swarm":
		action := strutil.MapString(input, "action")
		who := strutil.MapString(input, "name")
		if action != "" {
			if who != "" {
				return strutil.Clip(name+" "+action+" "+who, 160)
			}
			return strutil.Clip(name+" "+action, 160)
		}
	}
	return ""
}

func agyToolBody(name string, input map[string]any) string {
	switch name {
	case "update_steps":
		steps, _ := input["steps"].([]any)
		if len(steps) == 0 {
			return ""
		}
		var lines []string
		for _, raw := range steps {
			m, _ := raw.(map[string]any)
			title := strutil.MapString(m, "title")
			if title == "" {
				continue
			}
			mark := "○"
			switch strutil.MapString(m, "status") {
			case "done":
				mark = "✓"
			case "in_progress":
				mark = "●"
			case "failed":
				mark = "✗"
			case "skipped":
				mark = "–"
			}
			lines = append(lines, mark+" "+title)
		}
		return strutil.ClipLines(strings.Join(lines, "\n"), 40)
	case "invoke_subagent":
		prompt := strutil.MapString(input, "Prompt")
		var meta []string
		for _, k := range []string{"TypeName", "Role", "Model", "Workspace"} {
			if v := strutil.MapString(input, k); v != "" {
				meta = append(meta, k+": "+v)
			}
		}
		if len(meta) == 0 && prompt == "" {
			return ""
		}
		if len(meta) > 0 && prompt != "" {
			return strutil.Clip(strings.Join(meta, " · ")+"\n\n"+prompt, 2000)
		}
		if prompt != "" {
			return strutil.Clip(prompt, 2000)
		}
		return strings.Join(meta, " · ")
	case "send_message":
		if msg := strutil.MapString(input, "Message"); msg != "" {
			return strutil.Clip(msg, 2000)
		}
	case "schedule":
		if p := strutil.MapString(input, "Prompt"); p != "" {
			return strutil.Clip(p, 2000)
		}
	case "run_workflow":
		if s := strutil.MapString(input, "Script", "ScriptPath"); s != "" {
			return strutil.ClipLines(strutil.Clip(s, 2000), 40)
		}
	case "swarm":
		if b := strutil.MapString(input, "brief"); b != "" {
			return strutil.Clip(b, 2000)
		}
	}
	return ""
}

func handoffDigestAgy(raw []byte, users *[]string, files map[string]struct{}, lastAssist *string) {
	var row struct {
		Type      string `json:"type"`
		Content   string `json:"content"`
		ToolCalls []struct {
			Args map[string]any `json:"args"`
		} `json:"tool_calls"`
	}
	if json.Unmarshal(raw, &row) != nil {
		return
	}
	switch row.Type {
	case "USER_INPUT":
		if text := unwrapAgyUserInput(row.Content); text != "" {
			*users = append(*users, text)
		}
	case "PLANNER_RESPONSE":
		if row.Content != "" {
			*lastAssist = strutil.Clip(row.Content, 1200)
		}
		for _, call := range row.ToolCalls {
			if path := strutil.MapString(call.Args, "Path", "path", "AbsolutePath", "TargetFile", "file_path"); path != "" {
				files[path] = struct{}{}
			}
		}
	}
}
