package main

import "testing"

func TestTurnOutputCountsRepliesSinceTheTurn(t *testing.T) {
	lines := []string{
		`{"type":"user","timestamp":"2026-11-23T08:00:00.000Z","message":{"role":"user","content":"first"}}`,
		`{"type":"assistant","timestamp":"2026-11-23T08:00:05.000Z","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"a"}],"usage":{"output_tokens":100}}}`,
		`{"type":"user","timestamp":"2026-11-23T08:10:00.000Z","message":{"role":"user","content":"second"}}`,
		// one reply over two lines: counted once
		`{"type":"assistant","timestamp":"2026-11-23T08:10:03.000Z","message":{"id":"m2","role":"assistant","content":[{"type":"thinking","thinking":"x"}],"usage":{"output_tokens":3520}}}`,
		`{"type":"assistant","timestamp":"2026-11-23T08:10:03.500Z","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"b"}],"usage":{"output_tokens":3520}}}`,
		`{"type":"assistant","timestamp":"2026-11-23T08:10:09.000Z","message":{"id":"m3","role":"assistant","content":[{"type":"text","text":"c"}],"usage":{"output_tokens":208}}}`,
	}
	tr := &transcript{tools: map[string]int{}}
	for _, l := range lines {
		tr.feedLine([]byte(l))
	}
	turn := int64(1795421400000) // 2026-11-23T08:10:00Z
	if got := tr.turnOutput(turn); got != 3728 {
		t.Fatalf("turn output %d, want 3728", got)
	}
	if got := tr.turnOutput(0); got != 3828 {
		t.Fatalf("all output %d, want 3828", got)
	}
	last, ewma, n := tr.latestTranscriptRate()
	// m1: 100/5s = 20.0; m2 ends at its last line: 3520/3.5s = 1005.7; m3 has
	// no preceding user step.
	if n != 2 || last != 1005.7 || ewma <= 20.0 {
		t.Fatalf("claude step rate got last=%v ewma=%v n=%d", last, ewma, n)
	}
}

// Real shape from 2026-12-02 (msg_011Chc6FRjTmWrYvVt697CMh): one reply over
// thinking / text / tool_use lines, each with the final output_tokens. The step
// must end at the tool_use line, not the thinking line (182.6 vs ~91 tok/s,
// OTel saw ~90 for this model).
func TestClaudeStepRateEndsAtLastBlockOfTheMessage(t *testing.T) {
	lines := []string{
		`{"type":"user","timestamp":"2026-12-02T02:13:57.445Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t0","content":"ok"}]}}`,
		`{"type":"assistant","timestamp":"2026-12-02T02:14:00.199Z","message":{"id":"m1","role":"assistant","content":[{"type":"thinking","thinking":"x"}],"usage":{"output_tokens":503}}}`,
		`{"type":"assistant","timestamp":"2026-12-02T02:14:00.212Z","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"y"}],"usage":{"output_tokens":503}}}`,
		`{"type":"assistant","timestamp":"2026-12-02T02:14:02.955Z","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{}}],"usage":{"output_tokens":503}}}`,
		// tool result then a single-line reply: the earlier step stays closed
		`{"type":"user","timestamp":"2026-12-02T02:14:10.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
		`{"type":"assistant","timestamp":"2026-12-02T02:14:14.000Z","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"z"}],"usage":{"output_tokens":400}}}`,
	}
	tr := &transcript{tools: map[string]int{}}
	for _, l := range lines {
		tr.feedLine([]byte(l))
	}
	if len(tr.stepRates) != 2 {
		t.Fatalf("steps %+v", tr.stepRates)
	}
	if got := tr.stepRates[0].durationMS; got != 5510 {
		t.Fatalf("m1 window %dms, want 5510 (user → tool_use line)", got)
	}
	last, ewma, n := tr.latestTranscriptRate()
	// m1: 503/5.51s = 91.3; m2: 400/4s = 100.0 → EWMA 0.4*100 + 0.6*91.3 = 94.8
	if n != 2 || last != 100.0 || ewma != 94.8 {
		t.Fatalf("got last=%v ewma=%v n=%d, want 100/94.8/2", last, ewma, n)
	}
	if got := tr.turnOutput(0); got != 903 {
		t.Fatalf("output counted once per message: %d, want 903", got)
	}
}

func TestTranscriptStepRateForCodexAndAgy(t *testing.T) {
	codexTr := &transcript{format: "codex", tools: map[string]int{}}
	for _, l := range []string{
		`{"type":"response_item","timestamp":"2026-11-26T12:00:00Z","payload":{"type":"message","role":"user","content":[{"text":"hi"}]}}`,
		`{"type":"event_msg","timestamp":"2026-11-26T12:00:04Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":100,"output_tokens":200},"total_token_usage":{"input_tokens":100,"output_tokens":200}}}}`,
		`{"type":"response_item","timestamp":"2026-11-26T12:01:00Z","payload":{"type":"function_call_output","call_id":"c1","output":"ok"}}`,
		`{"type":"event_msg","timestamp":"2026-11-26T12:01:05Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":200,"output_tokens":500},"total_token_usage":{"input_tokens":300,"output_tokens":700}}}}`,
	} {
		codexTr.feedCodex([]byte(l))
	}
	last, ewma, n := codexTr.latestTranscriptRate()
	// Step 1: 200/4s=50.0, Step 2: 500/5s=100.0 -> EWMA = 0.4*100 + 0.6*50 = 70.0
	if n != 2 || last != 100.0 || ewma != 70.0 {
		t.Fatalf("codex rate got last=%v ewma=%v n=%d, want 100/70/2", last, ewma, n)
	}

	agyTr := &transcript{format: "agy", tools: map[string]int{}}
	for _, l := range []string{
		`{"type":"USER_INPUT","created_at":"2026-11-26T12:04:56Z","content":"hi"}`,
		`{"type":"PLANNER_RESPONSE","created_at":"2026-11-26T12:04:57Z","model":"gemini-4-neon-high","output_tokens":400,"tool_calls":[{"name":"read_file","args":{}},{"name":"read_file","args":{}}]}`,
		`{"type":"GENERIC","created_at":"2026-11-26T12:05:00Z","content":"tool 1"}`,
		`{"type":"GENERIC","created_at":"2026-11-26T12:05:05Z","content":"tool 2"}`,
		// Final reply with no tool calls followed by long human pause must not distort rate.
		`{"type":"PLANNER_RESPONSE","created_at":"2026-11-26T12:05:06Z","model":"gemini-4-neon-high","output_tokens":300}`,
		`{"type":"USER_INPUT","created_at":"2026-11-26T12:10:06Z","content":"thanks"}`,
	} {
		agyTr.feedAgy([]byte(l))
	}
	alast, aewma, an := agyTr.latestTranscriptRate()
	// 400 / 8s (12:05:05 - 12:04:57) = 50.0 tok/s; final reply ignored.
	if an != 1 || alast != 50.0 || aewma != 50.0 {
		t.Fatalf("agy rate got last=%v ewma=%v n=%d, want 50/50/1", alast, aewma, an)
	}
}
