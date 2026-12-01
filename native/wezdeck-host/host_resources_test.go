package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReadHostResourcesUsesExistingGuardSnapshots(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WEZDECK_HOST_RESOURCE_STATE_DIR", root)
	for name, body := range map[string]string{
		"disk-guard/status.json": `{"heartbeat_at_ms":123,"level":"warn","host_mount":"/mnt/d","host_avail_bytes":20,"host_size_bytes":100,"headroom_pct":12,"warn_pct":10,"crit_pct":5,"avail_warn_gb":10,"avail_crit_gb":5,"vhdx_bytes":60,"guest_used_bytes":40,"guest_size_bytes":1000,"gap_bytes":20,"system":{"host_mount":"/mnt/c","level":"ok","host_avail_bytes":50,"host_size_bytes":100}}`,
		"oom-guard/status.json":  `{"heartbeat_at_ms":456,"level":"ok","mem_used_pct":42,"mem_total_mib":1024,"swap_used_pct":2,"swap_total_mib":2048,"warn_pct":85,"crit_pct":93,"swap_warn_pct":70,"swap_crit_pct":90,"loadavg_1":1.5,"loadavg_5":2.5,"cpu_used_pct":81.2,"psi_cpu_some10":14.5,"psi_io_some10":2.4,"psi_memory_some10":0.8,"sample_duration_ms":83,"top_cpu":[{"pid":42,"cpu_pct":125.3,"comm":"node"}],"top_memory":[{"pid":43,"memory_pct":8.7,"comm":"tsgo"}]}`,
	} {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	got := readHostResources()
	if got.SampledAt != 123 || got.WSL.Mount != "/mnt/d" || got.System.AvailBytes != 50 || got.GapBytes != 20 || got.GuestSize != 1000 {
		t.Fatalf("disk fields: %+v", got)
	}
	if got.HeadroomPct != 12 || got.WarnHeadroomPct != 10 || got.CritHeadroomPct != 5 || got.System.WarnAvailGiB != 10 || got.WSL.CritAvailGiB != 5 {
		t.Fatalf("disk thresholds: %+v", got)
	}
	if got.Memory.SampledAt != 456 || got.Memory.UsedPct != 42 || got.Memory.Load1 != 1.5 || got.Memory.LoadLevel != "ok" || got.Memory.PressureAxis != "memory" || got.Memory.CPUs < 1 {
		t.Fatalf("memory fields: %+v", got.Memory)
	}
	if got.Memory.WarnPct != 85 || got.Memory.CritPct != 93 || got.Memory.SwapWarnPct != 70 || got.Memory.SwapCritPct != 90 || got.Memory.SwapTotalMiB != 2048 {
		t.Fatalf("memory thresholds: %+v", got.Memory)
	}
	if got.Memory.CPUUsedPct == nil || *got.Memory.CPUUsedPct != 81.2 || got.Memory.PSICPU == nil || *got.Memory.PSICPU != 14.5 || got.Memory.PSIIO == nil || *got.Memory.PSIIO != 2.4 || got.Memory.PSIMemory == nil || *got.Memory.PSIMemory != 0.8 || got.Memory.SampleDurationMS == nil || *got.Memory.SampleDurationMS != 83 || len(got.Memory.TopCPU) != 1 || got.Memory.TopCPU[0].PID != 42 || len(got.Memory.TopMemory) != 1 || got.Memory.TopMemory[0].Command != "tsgo" {
		t.Fatalf("guest resource sample: %+v", got.Memory)
	}
	pressure := filepath.Join(root, "oom-guard", "status.json")
	if err := os.WriteFile(pressure, []byte(`{"heartbeat_at_ms":456,"level":"crit","mem_used_pct":50,"swap_used_pct":95,"loadavg_1":25,"warn_pct":85,"crit_pct":93,"swap_warn_pct":70,"swap_crit_pct":90}`), 0600); err != nil {
		t.Fatal(err)
	}
	got = readHostResources()
	if got.Memory.PressureAxis != "swap" || got.Memory.LoadLevel != "crit" || got.Memory.CPUUsedPct != nil || got.Memory.SampleDurationMS != nil {
		t.Fatalf("pressure source: %+v", got.Memory)
	}
}

func TestReadHostResourcesUsesFiveMinuteLoadForAlertLevel(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WEZDECK_HOST_RESOURCE_STATE_DIR", root)
	path := filepath.Join(root, "oom-guard/status.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"heartbeat_at_ms":456,"level":"ok","loadavg_1":12,"loadavg_5":2,"warn_pct":85,"crit_pct":93,"swap_warn_pct":70,"swap_crit_pct":90}`), 0600); err != nil {
		t.Fatal(err)
	}
	got := readHostResources()
	if got.Memory.LoadLevel != "ok" {
		t.Fatalf("instant load spike triggered alert: %+v", got.Memory)
	}
	if err := os.WriteFile(path, []byte(`{"heartbeat_at_ms":456,"level":"ok","loadavg_1":14,"loadavg_5":13,"warn_pct":85,"crit_pct":93,"swap_warn_pct":70,"swap_crit_pct":90}`), 0600); err != nil {
		t.Fatal(err)
	}
	if got = readHostResources(); got.Memory.LoadLevel != "warn" {
		t.Fatalf("sustained load did not trigger warning: %+v", got.Memory)
	}
}

func TestLoadGuardThresholdsFollowPluginOverride(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WEZDECK_REPO", root)
	for name, body := range map[string]string{
		"wezterm-x/plugins/load-guard/plugin.json": `{"badge":{"config":{"warn_loadavg_1":12,"crit_loadavg_1":24}}}`,
		"wezterm-x/local/plugins.json":             `{"config":{"load-guard":{"warn_loadavg_1":9,"crit_loadavg_1":18}}}`,
	} {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	warn, crit := loadGuardThresholds()
	if warn != 9 || crit != 18 {
		t.Fatalf("plugin override: %g/%g", warn, crit)
	}
	path := filepath.Join(root, "wezterm-x/local/plugins.json")
	if err := os.WriteFile(path, []byte(`{"config":{"load-guard":{"warn_loadavg_1":30}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	warn, crit = loadGuardThresholds()
	if warn != 12 || crit != 24 {
		t.Fatalf("invalid override changed thresholds: %g/%g", warn, crit)
	}
}

func TestDiskCandidatesStayWithinKnownLocations(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_HOST_RESOURCE_STATE_DIR", t.TempDir())
	cache := filepath.Join(home, ".cache/go-build")
	if err := os.MkdirAll(cache, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, "object"), make([]byte, 4096), 0600); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	got := diskCandidates()
	if time.Since(start) > 8*time.Second {
		t.Fatal("candidate scan exceeded its budget")
	}
	items := got["items"].([]diskCandidate)
	if len(items) != 1 || items[0].Path != cache || items[0].Bytes < 4096 || items[0].Volume != "wsl" {
		t.Fatalf("unexpected candidates: %+v", items)
	}
}

func TestDiskCandidatesDeduplicateWorktreeDependencies(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("WEZDECK_HOST_RESOURCE_STATE_DIR", t.TempDir())
	root := filepath.Join(home, "github/.worktrees/wezterm-config")
	for _, name := range []string{"one", "two"} {
		path := filepath.Join(root, name, "web/node_modules")
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(path, "object"), make([]byte, 4096), 0600); err != nil {
			t.Fatal(err)
		}
	}
	items := diskCandidates()["items"].([]diskCandidate)
	if len(items) != 1 || items[0].Kind != "dependencies" || items[0].Path != root || items[0].Bytes < 8192 || items[0].Count != 2 {
		t.Fatalf("dependency inventory: %+v", items)
	}
}
