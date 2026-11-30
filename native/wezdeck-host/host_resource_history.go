package main

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"time"
)

const resourceHistoryLimit = 128 << 10
const resourceHistorySamples = 240

type resourceHistorySample struct {
	SampledAt        int64   `json:"sampled_at"`
	Load1            float64 `json:"loadavg_1"`
	CPUUsedPct       float64 `json:"cpu_used_pct"`
	PSICPU           float64 `json:"psi_cpu_some10"`
	PSIIO            float64 `json:"psi_io_some10"`
	MemoryUsedPct    float64 `json:"mem_used_pct"`
	SwapUsedPct      float64 `json:"swap_used_pct"`
	SampleDurationMS int64   `json:"sample_duration_ms"`
}

func resourceHistoryPath() string {
	if path := os.Getenv("WEZDECK_HOST_RESOURCE_HISTORY_FILE"); path != "" {
		return path
	}
	if root := os.Getenv("WEZDECK_HOST_RESOURCE_STATE_DIR"); root != "" {
		return filepath.Join(root, "oom-guard", "history.ndjson")
	}
	return "/var/lib/wezterm-oom-guard/history.ndjson"
}

func readResourceHistory() []resourceHistorySample {
	file, err := os.Open(resourceHistoryPath())
	if err != nil {
		return nil
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil || info.Size() > resourceHistoryLimit {
		return nil
	}

	now := time.Now().UnixMilli()
	cutoff := now - int64((2 * time.Hour).Milliseconds())
	future := now + int64((90 * time.Second).Milliseconds())
	scanner := bufio.NewScanner(io.LimitReader(file, resourceHistoryLimit))
	scanner.Buffer(make([]byte, 256), 4096)
	samples := make([]resourceHistorySample, 0, resourceHistorySamples)
	var last int64
	for scanner.Scan() {
		var sample resourceHistorySample
		if json.Unmarshal(scanner.Bytes(), &sample) != nil ||
			sample.SampledAt <= last || sample.SampledAt < cutoff || sample.SampledAt > future ||
			sample.Load1 < 0 || sample.CPUUsedPct < 0 || sample.CPUUsedPct > 100 ||
			sample.PSICPU < 0 || sample.PSICPU > 100 || sample.PSIIO < 0 || sample.PSIIO > 100 ||
			sample.MemoryUsedPct < 0 || sample.MemoryUsedPct > 100 ||
			sample.SwapUsedPct < 0 || sample.SwapUsedPct > 100 {
			continue
		}
		last = sample.SampledAt
		samples = append(samples, sample)
		if len(samples) > resourceHistorySamples {
			samples = samples[1:]
		}
	}
	return samples
}
