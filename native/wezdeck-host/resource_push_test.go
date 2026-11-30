package main

import (
	"path/filepath"
	"testing"
	"time"
)

func TestResourcePushTransitionRestartAndRecovery(t *testing.T) {
	t.Setenv("WEZDECK_RESOURCE_PUSH_STATE_FILE", filepath.Join(t.TempDir(), "push.json"))
	now := time.Unix(1800000000, 0)
	data := hostResourceStatus{SampledAt: now.UnixMilli()}
	data.System.Level, data.WSL.Level = "ok", "ok"
	data.Memory.SampledAt = now.UnixMilli()
	data.Memory.Level = "ok"
	var events []pushEmitFrame
	emit := func(frame pushEmitFrame) bool {
		events = append(events, frame)
		return true
	}
	w := newResourcePushWatcher(emit)
	w.observe(data, now)
	data.WSL.Level = "crit"
	w.observe(data, now.Add(time.Second))
	if len(events) != 1 || events[0].Kind != "resource_critical" || events[0].Tag != "resource:wsl-disk" || events[0].TargetPath != "/console/host/resources" || events[0].URL != "/console/host/resources" {
		t.Fatalf("first critical event: %+v", events)
	}
	w.observe(data, now.Add(time.Minute))
	newWatcher := newResourcePushWatcher(emit)
	newWatcher.observe(data, now.Add(2*time.Minute))
	if len(events) != 1 {
		t.Fatalf("duplicate after restart: %+v", events)
	}
	newWatcher.observe(data, now.Add(14*time.Minute))
	if len(events) != 1 {
		t.Fatalf("stale state emitted: %+v", events)
	}
	data.WSL.Level = "ok"
	data.SampledAt = now.Add(15 * time.Minute).UnixMilli()
	newWatcher.observe(data, now.Add(15*time.Minute))
	data.WSL.Level = "crit"
	data.SampledAt = now.Add(15*time.Minute + 15*time.Second).UnixMilli()
	newWatcher.observe(data, now.Add(15*time.Minute+15*time.Second))
	if len(events) != 1 {
		t.Fatalf("single clear sample started a duplicate incident: %+v", events)
	}
	data.WSL.Level = "ok"
	data.SampledAt = now.Add(15*time.Minute + 30*time.Second).UnixMilli()
	newWatcher.observe(data, now.Add(15*time.Minute+30*time.Second))
	data.SampledAt = now.Add(15*time.Minute + 45*time.Second).UnixMilli()
	newWatcher.observe(data, now.Add(15*time.Minute+45*time.Second))
	data.WSL.Level = "crit"
	data.SampledAt = now.Add(16 * time.Minute).UnixMilli()
	newWatcher.observe(data, now.Add(16*time.Minute))
	if len(events) != 2 {
		t.Fatalf("new incident did not emit: %+v", events)
	}
}

func TestResourcePushCPUHoldAndDisconnectedRetry(t *testing.T) {
	t.Setenv("WEZDECK_RESOURCE_PUSH_STATE_FILE", filepath.Join(t.TempDir(), "push.json"))
	now := time.Unix(1800000000, 0)
	data := hostResourceStatus{SampledAt: now.UnixMilli()}
	data.System.Level, data.WSL.Level = "ok", "ok"
	data.Memory.SampledAt = now.UnixMilli()
	data.Memory.Level = "ok"
	data.Memory.Load1 = 17
	data.Memory.LoadLevel = "crit"
	connected := false
	var events []pushEmitFrame
	w := newResourcePushWatcher(func(frame pushEmitFrame) bool {
		if !connected {
			return false
		}
		events = append(events, frame)
		return true
	})
	w.observe(data, now)
	data.Memory.SampledAt = now.Add(time.Minute).UnixMilli()
	w.observe(data, now.Add(time.Minute))
	if len(events) != 0 {
		t.Fatalf("cpu push before hold: %+v", events)
	}
	data.Memory.SampledAt = now.Add(2 * time.Minute).UnixMilli()
	w.observe(data, now.Add(2*time.Minute))
	connected = true
	data.Memory.SampledAt = now.Add(150 * time.Second).UnixMilli()
	w.observe(data, now.Add(150*time.Second))
	if len(events) != 1 || events[0].Tag != "resource:cpu" {
		t.Fatalf("critical cpu push after reconnect: %+v", events)
	}
}
