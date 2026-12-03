package habit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHabitReportServesOnlySelectedFields(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_HABIT_SNAPSHOT_DIR", dir)
	data := `{
		"report": {
			"generated_at": "2026-11-28T01:00:00Z",
			"window": {"start": "2026-11-23", "end": "2026-11-28"},
			"concurrency": {"max_running": 2, "parallel_rate_pct": 33.3,
				"event_days": ["2026-11-28"], "excluded_transitions": 1},
			"work_focus": {"ok": true, "commits": 10, "web_related": 8, "areas": {"web": 8}},
			"plugins": {"git_churn": {
				"ok": true, "roots": ["~/work"], "include_remote_hosts": ["cnb.cool"],
				"authors": ["Example"], "exclude_repos": ["wezterm-config"],
				"exclude_repo_globs": [], "exclude_path_globs": ["vendor/**"],
				"repos_scanned": 12, "repos_with_activity": 2,
				"config_path": "/private/config.json",
				"top_repos": [{"repo": "private product"}]
			}},
			"agents": {"session": {"keywords": {"top": [{"term": "private phrase"}]}}}
		},
		"markdown": "Private weekly details"
	}`
	if err := os.WriteFile(filepath.Join(dir, "this.json"), []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}

	result, err := Report(json.RawMessage(`{"period":"this"}`))
	known := true // routed by readRPC (habit_routes_test.go)
	if err != nil || !known {
		t.Fatalf("readRPC: known=%t err=%v", known, err)
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "private phrase") || strings.Contains(string(encoded), "Private weekly details") ||
		strings.Contains(string(encoded), "private product") || strings.Contains(string(encoded), "/private/config.json") {
		t.Fatalf("read summary exposed raw report data: %s", encoded)
	}
	if strings.Contains(string(encoded), "web_related") ||
		strings.Contains(string(encoded), "output_scope") ||
		strings.Contains(string(encoded), "cnb.cool") {
		t.Fatalf("read summary exposed delivery statistics: %s", encoded)
	}
	if !strings.Contains(string(encoded), `"parallel_rate_pct":33.3`) ||
		!strings.Contains(string(encoded), `"excluded_concurrency_events":1`) {
		t.Fatalf("concurrency summary omitted: %s", encoded)
	}

	full, err := Report(json.RawMessage(`{"period":"this","include_markdown":true}`))
	if err != nil {
		t.Fatal(err)
	}
	fullJSON, _ := json.Marshal(full)
	if !strings.Contains(string(fullJSON), "Private weekly details") {
		t.Fatal("explicit full report omitted")
	}
}

func TestHabitReportRejectsUnknownPeriodAndHandlesMissingSnapshot(t *testing.T) {
	t.Setenv("WEZDECK_HABIT_SNAPSHOT_DIR", t.TempDir())
	if _, err := Report(json.RawMessage(`{"period":"../secrets"}`)); err == nil {
		t.Fatal("path traversal period accepted")
	}
	result, err := Report(json.RawMessage(`{"period":"last"}`))
	if err != nil {
		t.Fatal(err)
	}
	if result.(map[string]any)["available"] != true || result.(map[string]any)["present"] != false {
		t.Fatalf("missing snapshot: %v", result)
	}
}
