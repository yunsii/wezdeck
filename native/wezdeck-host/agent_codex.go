package main

// Codex adapter: rollout-*.jsonl lines (messages, tool calls, token_count).

import (
	"encoding/json"
	"strings"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

// feedCodex: ~/.codex/sessions/…/rollout-*.jsonl lines
// {type:response_item|event_msg|…, payload}.
func (t *transcript) feedCodex(raw []byte) {
	var line struct {
		Type      string `json:"type"`
		Timestamp string `json:"timestamp"`
		Payload   struct {
			Type    string `json:"type"`
			Role    string `json:"role"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			Metadata struct {
				Kinds []string `json:"content_item_kinds"`
				Items []struct {
					Provenance struct {
						Type string `json:"type"`
					} `json:"provenance"`
				} `json:"content_item_metadata"`
			} `json:"internal_chat_message_metadata_passthrough"`
			Name      string          `json:"name"`
			Arguments string          `json:"arguments"`
			Input     string          `json:"input"`
			CallID    string          `json:"call_id"`
			Output    json.RawMessage `json:"output"`
			Model     string          `json:"model"`
			Effort    string          `json:"effort"`
			Settings  struct {
				Model           string `json:"model"`
				ReasoningEffort string `json:"reasoning_effort"`
				ServiceTier     string `json:"service_tier"`
			} `json:"thread_settings"`
			Info *struct {
				Last struct {
					Input  int `json:"input_tokens"`
					Cached int `json:"cached_input_tokens"`
					Output int `json:"output_tokens"`
				} `json:"last_token_usage"`
				Total struct {
					Input  int `json:"input_tokens"`
					Cached int `json:"cached_input_tokens"`
					Output int `json:"output_tokens"`
				} `json:"total_token_usage"`
				Window int `json:"model_context_window"`
			} `json:"info"`
		} `json:"payload"`
	}
	if json.Unmarshal(raw, &line) != nil {
		return
	}
	p := line.Payload
	switch {
	case line.Type == "response_item" && p.Type == "message" && p.Role == "developer":
		for _, c := range p.Content {
			if t.feedCodexSkills(c.Text) {
				break
			}
		}
	case line.Type == "response_item" && p.Type == "message" && (p.Role == "user" || p.Role == "assistant"):
		var parts []string
		for i, c := range p.Content {
			part := c.Text
			if p.Role == "user" {
				var kind, origin string
				if len(p.Metadata.Kinds) == len(p.Content) {
					kind = p.Metadata.Kinds[i]
				}
				if len(p.Metadata.Items) == len(p.Content) {
					origin = p.Metadata.Items[i].Provenance.Type
				}
				part = codexUserPart(part, kind, origin)
			}
			if part != "" {
				parts = append(parts, part)
			}
		}
		text := strings.Join(parts, "\n")
		if strings.TrimSpace(text) != "" {
			t.messages = append(t.messages, chatMessage{Role: p.Role, Text: strutil.Clip(text, 8000), TS: line.Timestamp})
		}
		if p.Role == "user" {
			t.markStepStart(line.Timestamp)
		}
	case line.Type == "response_item" && (p.Type == "function_call" || p.Type == "custom_tool_call"):
		args := p.Arguments
		if args == "" {
			args = p.Input
		}
		t.addTool(p.CallID, p.Name, args, line.Timestamp)
	case line.Type == "response_item" && (p.Type == "function_call_output" || p.Type == "custom_tool_call_output"):
		t.markStepStart(line.Timestamp)
		var out string
		if json.Unmarshal(p.Output, &out) != nil {
			var obj struct {
				Content string `json:"content"`
				Output  string `json:"output"`
			}
			_ = json.Unmarshal(p.Output, &obj)
			out = obj.Content + obj.Output
		}
		t.setResult(p.CallID, out)
	case line.Type == "event_msg" && p.Type == "thread_settings_applied" && p.Settings.Model != "":
		t.usage.Model = p.Settings.Model
		t.usage.Effort = p.Settings.ReasoningEffort
		// Rollouts report priority, while the user-facing setting is Fast.
		t.usage.FastMode = p.Settings.ServiceTier == "priority" || p.Settings.ServiceTier == "fast"
	case line.Type == "turn_context" && p.Model != "":
		if p.Effort != "" || t.usage.Model != p.Model {
			t.usage.Effort = p.Effort
		}
		t.usage.Model = p.Model
	case line.Type == "event_msg" && p.Type == "token_count" && p.Info != nil:
		t.usage.Turns++
		t.usage.Context = p.Info.Last.Input
		t.usage.ContextLimit = p.Info.Window
		t.usage.Output = p.Info.Total.Output
		t.usage.CacheRead = p.Info.Total.Cached
		t.usage.Input = p.Info.Total.Input - p.Info.Total.Cached
		if p.Info.Last.Output > 0 {
			t.markOutput(line.Timestamp, p.Info.Last.Output)
		}
	}
}

// Codex records some model context with role=user. Classify each content item
// independently because actual user input may share the same message.
func codexUserPart(text, kind, origin string) string {
	if origin == "user" || strings.HasPrefix(kind, "user.") {
		return text
	}
	switch origin {
	case "agents_md", "harness":
		return ""
	}
	switch kind {
	case "agents_md.instructions", "environments.environment_context":
		return ""
	}
	// Older rollouts lack per-item metadata.
	if strings.HasPrefix(strings.TrimSpace(text), "# AGENTS.md instructions for ") {
		return ""
	}
	return userText(text)
}
