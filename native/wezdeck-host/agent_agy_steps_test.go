package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func agyStepsRow(at, a, b string) []byte {
	return []byte(fmt.Sprintf(`{"type":"PLANNER_RESPONSE","created_at":%q,"tool_calls":[{"name":"update_steps","args":{"steps":[{"title":"A","status":%q},{"title":"B","status":%q}]}}]}`, at, a, b))
}

func TestAgyLiveSteps(t *testing.T) {
	const t1, t2, t3 = "2026-12-28T08:00:00Z", "2026-12-28T08:01:00Z", "2026-12-28T08:02:00Z"
	ms := parseTranscriptTimeMS
	tr := &transcript{format: "agy", tools: map[string]int{}}
	tr.feedAgy(agyStepsRow(t1, "in_progress", "pending"))
	tr.feedAgy(agyStepsRow(t2, "in_progress", "pending"))
	l := tr.liveSteps("running", ms(t1))
	if l == nil || l.current() != 0 || l.Since != ms(t1) {
		t.Fatalf("same step keeps its start: %+v", l)
	}
	if tr.liveSteps("done", ms(t1)) != nil {
		t.Fatal("no list once the turn is over")
	}
	tr.feedAgy(agyStepsRow(t3, "done", "in_progress"))
	if l = tr.liveSteps("waiting", ms(t1)); l == nil || l.current() != 1 || l.Since != ms(t3) {
		t.Fatalf("next step: %+v", l)
	}
	tr.feedAgy([]byte(`{"type":"USER_INPUT","content":"also this","created_at":"2026-12-28T08:03:00Z"}`))
	if tr.liveSteps("running", ms(t1)) == nil {
		t.Fatal("a prompt queued into the turn keeps the list")
	}
	if tr.liveSteps("running", ms("2026-12-28T08:03:00Z")) != nil {
		t.Fatal("a new turn drops the abandoned list")
	}
	tr.feedAgy(agyStepsRow("2026-12-28T08:04:00Z", "done", "done"))
	if tr.liveSteps("running", ms(t1)) != nil {
		t.Fatal("a finished list goes")
	}
}

func TestAgyQuietSince(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.jsonl")
	if err := os.WriteFile(path, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	tr := &transcript{format: "agy", tools: map[string]int{}}
	if tr.agyQuietSince(path, "running", "") == 0 {
		t.Fatal("running with no call out: quiet since the last write")
	}
	if tr.agyQuietSince(path, "running", "background") != 0 || tr.agyQuietSince(path, "waiting", "") != 0 {
		t.Fatal("background / waiting is not a silent reply")
	}
	tr.feedAgy(agyStepsRow("2026-12-28T08:00:00Z", "in_progress", "pending"))
	if tr.agyQuietSince(path, "running", "") != 0 {
		t.Fatal("a call is out: the agent waits on it")
	}
}
