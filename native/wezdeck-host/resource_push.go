package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const resourcePushRepeat = 6 * time.Hour
const resourceCPUHold = 2 * time.Minute

type resourcePushEntry struct {
	Level         string `json:"level"`
	CriticalSince int64  `json:"critical_since,omitempty"`
	LastSent      int64  `json:"last_sent,omitempty"`
	ClearSamples  int    `json:"clear_samples,omitempty"`
}

type resourcePushWatcher struct {
	entries map[string]resourcePushEntry
	emit    func(pushEmitFrame) bool
	path    string
}

func resourcePushPath() string {
	if path := os.Getenv("WEZDECK_RESOURCE_PUSH_STATE_FILE"); path != "" {
		return path
	}
	state := os.Getenv("XDG_STATE_HOME")
	if state == "" {
		home, _ := os.UserHomeDir()
		state = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(state, "wezdeck", "resource-push.json")
}

func newResourcePushWatcher(emit func(pushEmitFrame) bool) *resourcePushWatcher {
	w := &resourcePushWatcher{
		entries: make(map[string]resourcePushEntry), emit: emit, path: resourcePushPath(),
	}
	if raw, err := os.ReadFile(w.path); err == nil {
		_ = json.Unmarshal(raw, &w.entries)
	}
	if w.entries == nil {
		w.entries = make(map[string]resourcePushEntry)
	}
	return w
}

func resourcePushLevels(data hostResourceStatus, now time.Time) map[string]string {
	levels := make(map[string]string)
	if data.SampledAt > 0 && now.Sub(time.UnixMilli(data.SampledAt)) < 13*time.Minute {
		levels["system-disk"] = data.System.Level
		levels["wsl-disk"] = data.WSL.Level
	}
	if data.Processes.SampledAt > 0 {
		levels["wezdeck-process"] = data.Processes.Level
	}
	if data.Inotify.SampledAt > 0 && data.Inotify.Limit > 0 {
		levels["inotify"] = data.Inotify.Level
	}
	if data.Memory.SampledAt > 0 && now.Sub(time.UnixMilli(data.Memory.SampledAt)) < 90*time.Second {
		levels["memory"] = data.Memory.Level
		levels["cpu"] = data.Memory.LoadLevel
	}
	return levels
}

func (w *resourcePushWatcher) observe(data hostResourceStatus, now time.Time) {
	changed := false
	for source, level := range resourcePushLevels(data, now) {
		previous := w.entries[source]
		current := previous
		if level != previous.Level {
			hostlog.Logf("resource_alert", "source=%s from=%s to=%s outcome=state", source, previous.Level, level)
			current.Level = level
			changed = true
		}
		if level != "crit" {
			if current.CriticalSince != 0 {
				current.CriticalSince = 0
				changed = true
			}
			if current.LastSent != 0 {
				current.ClearSamples++
				if current.ClearSamples >= 2 {
					current.LastSent = 0
					current.ClearSamples = 0
				}
				changed = true
			}
		} else {
			if current.ClearSamples != 0 {
				current.ClearSamples = 0
				changed = true
			}
			if current.CriticalSince == 0 {
				current.CriticalSince = now.UnixMilli()
				changed = true
			}
			ready := source != "cpu" || now.Sub(time.UnixMilli(current.CriticalSince)) >= resourceCPUHold
			if ready && (current.LastSent == 0 || now.Sub(time.UnixMilli(current.LastSent)) >= resourcePushRepeat) {
				if w.emit(pushEmitFrame{
					T: "push.emit", EventID: fmt.Sprintf("resource-%s-%d", source, now.UnixMilli()),
					Kind: "resource_critical", Tag: "resource:" + source,
					URL: "/console/host/resources", TargetPath: "/console/host/resources",
					Title: "主机资源严重告警", Body: resourcePushBody(source, data),
				}) {
					current.LastSent = now.UnixMilli()
					changed = true
					hostlog.Logf("resource_alert", "source=%s level=crit outcome=emit", source)
				}
			}
		}
		w.entries[source] = current
	}
	if changed {
		w.save()
	}
}

func resourcePushBody(source string, data hostResourceStatus) string {
	switch source {
	case "system-disk":
		return fmt.Sprintf("系统盘可用 %.1f GiB", float64(data.System.AvailBytes)/(1<<30))
	case "wsl-disk":
		return fmt.Sprintf("WSL 磁盘可用 %.1f GiB", float64(data.WSL.AvailBytes)/(1<<30))
	case "memory":
		return fmt.Sprintf("WSL 内存使用 %.0f%%，交换空间使用 %.0f%%", data.Memory.UsedPct, data.Memory.SwapPct)
	case "wezdeck-process":
		item, _ := worstWezdeckProcess(data.Processes)
		return fmt.Sprintf("WezDeck %s 打开了 %d 个文件，占用内存 %d MiB", item.Role, item.FDs, item.RSSMiB)
	case "inotify":
		body := fmt.Sprintf("inotify 实例已用 %d / %d，新的开发服务器可能起不来", data.Inotify.Used, data.Inotify.Limit)
		if len(data.Inotify.Top) > 0 {
			top := data.Inotify.Top[0]
			body += fmt.Sprintf("；%s ×%d 占 %d 个", top.Command, top.Processes, top.Instances)
		}
		return body
	default:
		return fmt.Sprintf("WSL 负载 %.1f / %d 核，持续超过两分钟", data.Memory.Load1, data.Memory.CPUs)
	}
}

func (w *resourcePushWatcher) save() {
	if err := os.MkdirAll(filepath.Dir(w.path), 0o700); err != nil {
		hostlog.Logf("resource_alert", "outcome=state_failed err=%q", err)
		return
	}
	file, err := os.CreateTemp(filepath.Dir(w.path), ".resource-push-")
	if err != nil {
		hostlog.Logf("resource_alert", "outcome=state_failed err=%q", err)
		return
	}
	defer os.Remove(file.Name())
	if err := json.NewEncoder(file).Encode(w.entries); err != nil {
		file.Close()
		return
	}
	if err := file.Close(); err != nil {
		return
	}
	if err := os.Rename(file.Name(), w.path); err != nil {
		hostlog.Logf("resource_alert", "outcome=state_failed err=%q", err)
	}
}
