package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestResourceHistoryIsOptInBoundedAndSkipsBadRows(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WEZDECK_HOST_RESOURCE_STATE_DIR", root)
	path := filepath.Join(root, "oom-guard", "history.ndjson")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	start := now - 244*30_000
	var body strings.Builder
	for i := 0; i < 245; i++ {
		fmt.Fprintf(&body, `{"sampled_at":%d,"loadavg_1":2.5,"cpu_used_pct":25,"psi_cpu_some10":1,"psi_io_some10":2,"mem_used_pct":40,"swap_used_pct":5,"sample_duration_ms":80}`+"\n", start+int64(i)*30_000)
		if i == 10 {
			body.WriteString("bad-json\n")
		}
	}
	if err := os.WriteFile(path, []byte(body.String()), 0600); err != nil {
		t.Fatal(err)
	}
	plain, ok, err := readRPC("host.resources", json.RawMessage(`{}`))
	if err != nil || !ok || len(plain.(hostResourceStatus).History) != 0 {
		t.Fatalf("ordinary resource read included history: %v %v", ok, err)
	}
	result, ok, err := readRPC("host.resources", json.RawMessage(`{"include_history":true}`))
	if err != nil || !ok {
		t.Fatalf("history read: %v %v", ok, err)
	}
	history := result.(hostResourceStatus).History
	if len(history) != 240 || history[0].SampledAt < now-int64((2*time.Hour).Milliseconds()) || history[len(history)-1].SampledAt != now {
		t.Fatalf("unexpected history window: count=%d first=%d last=%d", len(history), history[0].SampledAt, history[len(history)-1].SampledAt)
	}
	if history[0].CPUUsedPct != 25 || history[0].PSIIO != 2 {
		t.Fatalf("history fields: %+v", history[0])
	}
	if err := os.WriteFile(path, []byte(strings.Repeat("x", resourceHistoryLimit+1)), 0600); err != nil {
		t.Fatal(err)
	}
	if len(readResourceHistory()) != 0 {
		t.Fatal("oversized history should not be read")
	}
}
