package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type hostVolume struct {
	Mount        string  `json:"mount"`
	Level        string  `json:"level"`
	AvailBytes   int64   `json:"avail_bytes"`
	SizeBytes    int64   `json:"size_bytes"`
	WarnAvailGiB float64 `json:"warn_avail_gib"`
	CritAvailGiB float64 `json:"crit_avail_gib"`
}

type hostResourceStatus struct {
	SampledAt       int64      `json:"sampled_at"`
	System          hostVolume `json:"system"`
	WSL             hostVolume `json:"wsl"`
	VHDXBytes       int64      `json:"vhdx_bytes"`
	GuestUsed       int64      `json:"guest_used_bytes"`
	GuestSize       int64      `json:"guest_size_bytes"`
	GapBytes        int64      `json:"gap_bytes"`
	HeadroomPct     float64    `json:"headroom_pct"`
	WarnHeadroomPct float64    `json:"warn_headroom_pct"`
	CritHeadroomPct float64    `json:"crit_headroom_pct"`
	Memory          struct {
		SampledAt        int64    `json:"sampled_at"`
		Level            string   `json:"level"`
		UsedPct          float64  `json:"used_pct"`
		TotalMiB         int64    `json:"total_mib"`
		SwapPct          float64  `json:"swap_used_pct"`
		SwapTotalMiB     int64    `json:"swap_total_mib"`
		WarnPct          float64  `json:"warn_pct"`
		CritPct          float64  `json:"crit_pct"`
		SwapWarnPct      float64  `json:"swap_warn_pct"`
		SwapCritPct      float64  `json:"swap_crit_pct"`
		PressureAxis     string   `json:"pressure_axis"`
		Load1            float64  `json:"loadavg_1"`
		Load5            float64  `json:"loadavg_5"`
		LoadLevel        string   `json:"load_level"`
		LoadWarn         float64  `json:"load_warn"`
		LoadCrit         float64  `json:"load_crit"`
		CPUs             int      `json:"cpus"`
		CPUUsedPct       *float64 `json:"cpu_used_pct"`
		PSICPU           *float64 `json:"psi_cpu_some10"`
		PSIIO            *float64 `json:"psi_io_some10"`
		PSIMemory        *float64 `json:"psi_memory_some10"`
		SampleDurationMS *int64   `json:"sample_duration_ms"`
		TopCPU           []struct {
			PID     int     `json:"pid"`
			CPUPct  float64 `json:"cpu_pct"`
			Command string  `json:"comm"`
		} `json:"top_cpu"`
		TopMemory []struct {
			PID       int     `json:"pid"`
			MemoryPct float64 `json:"memory_pct"`
			Command   string  `json:"comm"`
		} `json:"top_memory"`
	} `json:"memory"`
	Processes wezdeckProcessStatus `json:"processes"`
	Inotify   inotifyUsage         `json:"inotify"`
	// the subscription login's end (agent_login.go); absent when unknown
	AgentLogin *agentLogin `json:"agent_login,omitempty"`
	// sessions put to sleep under pressure (session_auto_dormant.go)
	AutoDormant autoDormantStatus       `json:"auto_dormant"`
	History     []resourceHistorySample `json:"history,omitempty"`
}

func resourceStateRoot() string {
	if root := os.Getenv("WEZDECK_HOST_RESOURCE_STATE_DIR"); root != "" {
		return root
	}
	return filepath.Dir(filepath.Dir(attention.File()))
}

func loadGuardThresholds() (float64, float64) {
	warn, crit := 12.0, 24.0
	var plugin struct {
		Badge struct {
			Config struct {
				Warn float64 `json:"warn_loadavg_1"`
				Crit float64 `json:"crit_loadavg_1"`
			} `json:"config"`
		} `json:"badge"`
	}
	if raw, err := os.ReadFile(filepath.Join(wezrepo.Root(), "wezterm-x", "plugins", "load-guard", "plugin.json")); err == nil && json.Unmarshal(raw, &plugin) == nil {
		if plugin.Badge.Config.Warn > 0 && plugin.Badge.Config.Crit > plugin.Badge.Config.Warn {
			warn, crit = plugin.Badge.Config.Warn, plugin.Badge.Config.Crit
		}
	}
	var local struct {
		Config map[string]struct {
			Warn float64 `json:"warn_loadavg_1"`
			Crit float64 `json:"crit_loadavg_1"`
		} `json:"config"`
	}
	if raw, err := os.ReadFile(filepath.Join(wezrepo.Root(), "wezterm-x", "local", "plugins.json")); err == nil && json.Unmarshal(raw, &local) == nil {
		if value, ok := local.Config["load-guard"]; ok {
			candidateWarn, candidateCrit := warn, crit
			if value.Warn > 0 {
				candidateWarn = value.Warn
			}
			if value.Crit > 0 {
				candidateCrit = value.Crit
			}
			if candidateCrit > candidateWarn {
				warn, crit = candidateWarn, candidateCrit
			}
		}
	}
	return warn, crit
}

func readHostResources() hostResourceStatus {
	var result hostResourceStatus
	result.Memory.CPUs = runtime.NumCPU()
	result.Processes = readWezdeckProcesses()
	result.Inotify = readInotifyUsage()
	result.AgentLogin = readClaudeLogin(time.Now())
	root := resourceStateRoot()
	var disk struct {
		Heartbeat    int64   `json:"heartbeat_at_ms"`
		Level        string  `json:"level"`
		Mount        string  `json:"host_mount"`
		Avail        int64   `json:"host_avail_bytes"`
		Size         int64   `json:"host_size_bytes"`
		VHDX         int64   `json:"vhdx_bytes"`
		Guest        int64   `json:"guest_used_bytes"`
		GuestSize    int64   `json:"guest_size_bytes"`
		Gap          int64   `json:"gap_bytes"`
		HeadroomPct  float64 `json:"headroom_pct"`
		WarnPct      float64 `json:"warn_pct"`
		CritPct      float64 `json:"crit_pct"`
		AvailWarnGiB float64 `json:"avail_warn_gb"`
		AvailCritGiB float64 `json:"avail_crit_gb"`
		System       struct {
			Mount string `json:"host_mount"`
			Level string `json:"level"`
			Avail int64  `json:"host_avail_bytes"`
			Size  int64  `json:"host_size_bytes"`
		} `json:"system"`
	}
	if raw, err := os.ReadFile(filepath.Join(root, "disk-guard", "status.json")); err == nil && json.Unmarshal(raw, &disk) == nil {
		result.SampledAt = disk.Heartbeat
		result.WSL = hostVolume{Mount: disk.Mount, Level: disk.Level, AvailBytes: disk.Avail, SizeBytes: disk.Size, WarnAvailGiB: disk.AvailWarnGiB, CritAvailGiB: disk.AvailCritGiB}
		result.System = hostVolume{Mount: disk.System.Mount, Level: disk.System.Level, AvailBytes: disk.System.Avail, SizeBytes: disk.System.Size, WarnAvailGiB: disk.AvailWarnGiB, CritAvailGiB: disk.AvailCritGiB}
		result.VHDXBytes, result.GuestUsed, result.GuestSize, result.GapBytes = disk.VHDX, disk.Guest, disk.GuestSize, disk.Gap
		result.HeadroomPct, result.WarnHeadroomPct, result.CritHeadroomPct = disk.HeadroomPct, disk.WarnPct, disk.CritPct
	}
	var oom struct {
		Heartbeat        int64    `json:"heartbeat_at_ms"`
		Level            string   `json:"level"`
		Used             float64  `json:"mem_used_pct"`
		Total            int64    `json:"mem_total_mib"`
		Swap             float64  `json:"swap_used_pct"`
		SwapTotal        int64    `json:"swap_total_mib"`
		WarnPct          float64  `json:"warn_pct"`
		CritPct          float64  `json:"crit_pct"`
		SwapWarn         float64  `json:"swap_warn_pct"`
		SwapCrit         float64  `json:"swap_crit_pct"`
		Load1            float64  `json:"loadavg_1"`
		Load5            float64  `json:"loadavg_5"`
		CPUUsedPct       *float64 `json:"cpu_used_pct"`
		PSICPU           *float64 `json:"psi_cpu_some10"`
		PSIIO            *float64 `json:"psi_io_some10"`
		PSIMemory        *float64 `json:"psi_memory_some10"`
		SampleDurationMS *int64   `json:"sample_duration_ms"`
		TopCPU           []struct {
			PID     int     `json:"pid"`
			CPUPct  float64 `json:"cpu_pct"`
			Command string  `json:"comm"`
		} `json:"top_cpu"`
		TopMemory []struct {
			PID       int     `json:"pid"`
			MemoryPct float64 `json:"memory_pct"`
			Command   string  `json:"comm"`
		} `json:"top_memory"`
	}
	if raw, err := os.ReadFile(filepath.Join(root, "oom-guard", "status.json")); err == nil && json.Unmarshal(raw, &oom) == nil {
		result.Memory.SampledAt = oom.Heartbeat
		result.Memory.Level, result.Memory.UsedPct, result.Memory.TotalMiB = oom.Level, oom.Used, oom.Total
		result.Memory.SwapPct, result.Memory.Load1, result.Memory.Load5 = oom.Swap, oom.Load1, oom.Load5
		result.Memory.CPUUsedPct = oom.CPUUsedPct
		result.Memory.PSICPU, result.Memory.PSIIO, result.Memory.PSIMemory = oom.PSICPU, oom.PSIIO, oom.PSIMemory
		result.Memory.SampleDurationMS = oom.SampleDurationMS
		result.Memory.TopCPU, result.Memory.TopMemory = oom.TopCPU, oom.TopMemory
		result.Memory.SwapTotalMiB = oom.SwapTotal
		warn, crit := oom.WarnPct, oom.CritPct
		swapWarn, swapCrit := oom.SwapWarn, oom.SwapCrit
		if warn == 0 {
			warn = 85
		}
		if crit == 0 {
			crit = 93
		}
		if swapWarn == 0 {
			swapWarn = 70
		}
		if swapCrit == 0 {
			swapCrit = 90
		}
		result.Memory.WarnPct, result.Memory.CritPct = warn, crit
		result.Memory.SwapWarnPct, result.Memory.SwapCritPct = swapWarn, swapCrit
		result.Memory.LoadWarn, result.Memory.LoadCrit = loadGuardThresholds()
		severity := func(value, warning, critical float64) int {
			if value >= critical {
				return 2
			}
			if value >= warning {
				return 1
			}
			return 0
		}
		memSeverity := severity(oom.Used, warn, crit)
		swapSeverity := severity(oom.Swap, swapWarn, swapCrit)
		result.Memory.PressureAxis = "memory"
		if swapSeverity > memSeverity || (swapSeverity == memSeverity && oom.Swap > oom.Used) {
			result.Memory.PressureAxis = "swap"
		}
		load5 := oom.Load5
		if load5 <= 0 {
			// Older guard snapshots did not publish loadavg_5.
			load5 = oom.Load1
		}
		// loadavg_1 is noisy: a single recorder interval can be inflated by an
		// I/O wait burst. Use the five-minute average for the user-facing level
		// while still exposing loadavg_1 as the current value.
		switch {
		case load5 >= result.Memory.LoadCrit:
			result.Memory.LoadLevel = "crit"
		case load5 >= result.Memory.LoadWarn:
			result.Memory.LoadLevel = "warn"
		default:
			result.Memory.LoadLevel = "ok"
		}
	}
	result.AutoDormant = readAutoDormantStatus(result, time.Now())
	return result
}

type diskCandidate struct {
	Label  string `json:"label"`
	Path   string `json:"path"`
	Bytes  int64  `json:"bytes"`
	Kind   string `json:"kind"`
	Count  int    `json:"count,omitempty"`
	Volume string `json:"volume"`
}

func diskCandidates() map[string]any {
	home, _ := os.UserHomeDir()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	candidates := []diskCandidate{}
	partial := false
	add := func(path, label, kind, volume string) {
		if ctx.Err() != nil {
			return
		}
		if _, err := os.Stat(path); err != nil {
			return
		}
		probe, stop := context.WithTimeout(ctx, 1500*time.Millisecond)
		out, err := exec.CommandContext(probe, "du", "-sx", "-B1", path).Output()
		stop()
		if err != nil {
			if probe.Err() != nil {
				partial = true
			}
			return
		}
		fields := strings.Fields(string(out))
		if len(fields) == 0 {
			return
		}
		bytes, err := strconv.ParseInt(fields[0], 10, 64)
		if err == nil && bytes > 0 {
			candidates = append(candidates, diskCandidate{Label: label, Path: path, Bytes: bytes, Kind: kind, Volume: volume})
		}
	}
	for _, item := range []struct{ path, label, kind string }{
		{filepath.Join(home, ".cache/go-build"), "Go build cache", "cache"},
		{filepath.Join(home, ".npm/_cacache"), "npm cache", "cache"},
		{filepath.Join(home, ".cache/pnpm"), "pnpm metadata cache", "cache"},
	} {
		add(item.path, item.label, item.kind, "wsl")
	}
	depsRoot := filepath.Join(home, "github/.worktrees/wezterm-config")
	if dirs, err := os.ReadDir(depsRoot); err == nil {
		paths := []string{}
		for _, dir := range dirs {
			if !dir.IsDir() {
				continue
			}
			path := filepath.Join(depsRoot, dir.Name(), "web/node_modules")
			if info, err := os.Lstat(path); err == nil && info.IsDir() {
				paths = append(paths, path)
			}
		}
		if len(paths) > 0 {
			probe, stop := context.WithTimeout(ctx, 6*time.Second)
			out, err := exec.CommandContext(probe, "du", append([]string{"-scx", "-B1"}, paths...)...).Output()
			dep := diskCandidate{Label: "Web dependencies", Path: depsRoot, Kind: "dependencies", Count: len(paths), Volume: "wsl"}
			if probe.Err() != nil {
				partial = true
			}
			stop()
			if err == nil {
				lines := strings.Split(strings.TrimSpace(string(out)), "\n")
				fields := strings.Fields(lines[len(lines)-1])
				if len(fields) > 0 {
					if bytes, err := strconv.ParseInt(fields[0], 10, 64); err == nil {
						dep.Bytes = bytes
					}
				}
			}
			candidates = append(candidates, dep)
		}
	}
	if root := resourceStateRoot(); strings.HasPrefix(root, "/mnt/c/Users/") {
		userHome := filepath.Dir(filepath.Dir(filepath.Dir(filepath.Dir(root))))
		add(filepath.Join(userHome, "AppData/Local/Google/Chrome/User Data/Default/Service Worker/CacheStorage"), "Chrome Service Worker cache", "cache", "system")
	}
	for _, root := range []string{filepath.Join(home, "work"), filepath.Join(home, "github")} {
		if ctx.Err() != nil {
			break
		}
		// Workstations are the main source of independent build output.
		families, _ := os.ReadDir(filepath.Join(root, ".worktrees"))
		for _, family := range families {
			if !family.IsDir() || ctx.Err() != nil || len(candidates) >= 24 {
				continue
			}
			worktrees, _ := os.ReadDir(filepath.Join(root, ".worktrees", family.Name()))
			for _, tree := range worktrees {
				if !tree.IsDir() || ctx.Err() != nil || len(candidates) >= 24 {
					continue
				}
				for _, name := range []string{".next", ".turbo"} {
					add(filepath.Join(root, ".worktrees", family.Name(), tree.Name(), name), family.Name()+"/"+tree.Name()+"/"+name, "build", "wsl")
				}
			}
		}
		// A bounded project-level walk avoids dependency-internal build dirs.
		projects, _ := os.ReadDir(root)
		for _, project := range projects {
			if !project.IsDir() || strings.HasPrefix(project.Name(), ".") {
				continue
			}
			for _, name := range []string{".next", ".turbo"} {
				if len(candidates) >= 24 || ctx.Err() != nil {
					break
				}
				add(filepath.Join(root, project.Name(), name), project.Name()+"/"+name, "build", "wsl")
			}
		}
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].Bytes > candidates[j].Bytes })
	if len(candidates) > 8 {
		candidates = candidates[:8]
	}
	return map[string]any{"v": 1, "ok": true, "items": candidates, "partial": partial || ctx.Err() != nil}
}
