package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSubagentsOfReadsMetaAndTranscript(t *testing.T) {
	dir := t.TempDir()
	parent := filepath.Join(dir, "sess.jsonl")
	sub := filepath.Join(dir, "sess", "subagents")
	_ = os.MkdirAll(sub, 0o755)
	_ = os.WriteFile(parent, []byte("{}\n"), 0o600)
	write := func(name, body string) { _ = os.WriteFile(filepath.Join(sub, name), []byte(body), 0o600) }
	write("agent-aaa.meta.json", `{"agentType":"general-purpose","description":"/code-review high","name":"code-review","requestShape":"background"}`)
	write("agent-aaa.jsonl", `{"type":"user","timestamp":"2026-11-23T01:00:00Z","message":{"content":"review"}}
{"type":"assistant","timestamp":"2026-11-23T01:00:05Z","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x/relay.go"}}]}}
{"type":"assistant","timestamp":"2026-11-23T01:00:09Z","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"go test ./..."}}]}}
`)
	write("agent-bbb.meta.json", `{"agentType":"web-fetch","description":"Read docs","requestShape":"foreground","finished":true}`)
	write("agent-bbb.jsonl", `{"type":"user","timestamp":"2026-11-23T00:50:00Z","message":{"content":"x"}}`+"\n")
	// silent for an hour, never finished: still listed, as stale
	write("agent-ccc.meta.json", `{"agentType":"Explore","description":"hung"}`)
	hour := time.Now().Add(-time.Hour)
	_ = os.Chtimes(filepath.Join(sub, "agent-ccc.meta.json"), hour, hour)
	// stale past the keep window: gone
	write("agent-ddd.meta.json", `{"agentType":"Explore","description":"long gone"}`)
	old := time.Now().Add(-3 * time.Hour)
	_ = os.Chtimes(filepath.Join(sub, "agent-ddd.meta.json"), old, old)

	got := subagentsOf(parent)
	if len(got) != 2 {
		t.Fatalf("want running + stale only (finished ones leave), got %+v", got)
	}
	a := got[0]
	if a.ID != "aaa" || a.State != "running" || !a.Background || a.Tools != 2 || a.Name != "code-review" ||
		a.LastTool == "" || a.StartedAt != "2026-11-23T01:00:00Z" {
		t.Fatalf("running subagent wrong: %+v", a)
	}
	if got[1].ID != "ccc" || got[1].State != "stale" {
		t.Fatalf("stale subagent wrong: %+v", got[1])
	}
}

// Rows keep their launch order: an older one that just called a tool does
// not jump ahead of a newer one (the list used to reorder on every write).
func TestSubagentsOfKeepsLaunchOrder(t *testing.T) {
	dir := t.TempDir()
	parent := filepath.Join(dir, "sess.jsonl")
	sub := filepath.Join(dir, "sess", "subagents")
	_ = os.MkdirAll(sub, 0o755)
	_ = os.WriteFile(parent, []byte("{}\n"), 0o600)
	write := func(name, body string) { _ = os.WriteFile(filepath.Join(sub, name), []byte(body), 0o600) }
	for _, id := range []string{"zzz", "mmm", "aaa"} {
		write("agent-"+id+".meta.json", `{"agentType":"Explore","description":"`+id+`"}`)
	}
	write("agent-zzz.jsonl", `{"type":"user","timestamp":"2026-12-05T01:00:00Z","message":{"content":"x"}}`+"\n")
	write("agent-mmm.jsonl", `{"type":"user","timestamp":"2026-12-05T01:00:10Z","message":{"content":"x"}}`+"\n")
	write("agent-aaa.jsonl", `{"type":"user","timestamp":"2026-12-05T01:00:20Z","message":{"content":"x"}}`+"\n")
	// the newest write is the oldest one's, the oldest write the newest one's
	now := time.Now()
	_ = os.Chtimes(filepath.Join(sub, "agent-zzz.jsonl"), now, now)
	_ = os.Chtimes(filepath.Join(sub, "agent-aaa.jsonl"), now.Add(-time.Minute), now.Add(-time.Minute))
	for round := 0; round < 3; round++ {
		got := subagentsOf(parent)
		if len(got) != 3 || got[0].ID != "zzz" || got[1].ID != "mmm" || got[2].ID != "aaa" {
			t.Fatalf("round %d: want launch order zzz, mmm, aaa, got %+v", round, got)
		}
		later := now.Add(time.Duration(round+1) * time.Second)
		_ = os.Chtimes(filepath.Join(sub, "agent-mmm.jsonl"), later, later)
	}
}

// A subagent stopped with TaskStop or Esc never gets "finished" in its meta:
// its last row is the interrupt. It leaves at once instead of hanging on as
// stale for two hours.
func TestSubagentsOfDropsInterrupted(t *testing.T) {
	dir := t.TempDir()
	parent := filepath.Join(dir, "sess.jsonl")
	sub := filepath.Join(dir, "sess", "subagents")
	_ = os.MkdirAll(sub, 0o755)
	_ = os.WriteFile(parent, []byte("{}\n"), 0o600)
	write := func(name, body string) { _ = os.WriteFile(filepath.Join(sub, name), []byte(body), 0o600) }
	for _, id := range []string{"killed", "resumed"} {
		write("agent-"+id+".meta.json", `{"agentType":"general-purpose","description":"`+id+`"}`)
	}
	start := `{"isSidechain":true,"type":"user","timestamp":"2026-12-22T09:18:52Z","message":{"content":"review"}}
{"isSidechain":true,"type":"assistant","timestamp":"2026-12-22T09:19:00Z","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"git diff"}}]}}
{"isSidechain":true,"type":"user","timestamp":"2026-12-22T09:20:09Z","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}}
`
	write("agent-killed.jsonl", start+`{"type":"api-request","timestamp":"2026-12-22T09:20:10Z"}
`)
	// an interrupt followed by more work is not the end
	write("agent-resumed.jsonl", start+`{"isSidechain":true,"type":"assistant","timestamp":"2026-12-22T09:21:00Z","message":{"content":[{"type":"text","text":"go on"}]}}
`)
	got := subagentsOf(parent)
	if len(got) != 1 || got[0].ID != "resumed" {
		t.Fatalf("want only the resumed one, got %+v", got)
	}
}
