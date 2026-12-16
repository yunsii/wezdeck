package main

import "testing"

// toolUseResult is an object for most tools, plain text when the call failed
// or was refused, an array for MCP tools: the call settles either way.
func TestToolResultOfAnyShapeSettlesItsCall(t *testing.T) {
	for _, extra := range []string{`{"stdout":"x"}`, `"Error: Exit code 1"`, `"User rejected tool use"`, `[{"type":"text","text":"x"}]`} {
		msgs := parseClaudeTranscript([]byte(
			`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"false"}}]}}`+"\n"+
				`{"type":"user","toolUseResult":`+extra+`,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"b1","content":"Exit code 1"}]}}`+"\n"), 10)
		if len(msgs) != 1 || msgs[0].Pending || msgs[0].Result != "Exit code 1" {
			t.Fatalf("toolUseResult %s: %+v", extra, msgs)
		}
	}
}
