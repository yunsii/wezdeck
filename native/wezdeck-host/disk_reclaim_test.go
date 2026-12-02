package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDiskReclaimRequiresConfirmationAndScopesStatus(t *testing.T) {
	dir := t.TempDir()
	status := filepath.Join(dir, "status.json")
	t.Setenv("WEZDECK_DISK_RECLAIM_STATUS_PATH", status)
	if _, err := startDiskReclaim(json.RawMessage(`{}`), "remote", "device-a"); err == nil {
		t.Fatal("reclaim started without confirmation")
	}
	stub := filepath.Join(dir, "stub.sh")
	argsFile := filepath.Join(dir, "args")
	if err := os.WriteFile(stub, []byte("#!/bin/bash\nprintf '%s\\n' \"$*\" > "+argsFile+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_DISK_RECLAIM_CMD", stub)
	result, err := startDiskReclaim(json.RawMessage(`{"confirm":true,"target_device":"device-b","command":"rm -rf /"}`), "remote", "device-a")
	if err != nil {
		t.Fatal(err)
	}
	id := result.(map[string]any)["task_id"].(string)
	if len(id) != 16 {
		t.Fatalf("unexpected task id %q", id)
	}
	if got := diskReclaimStatus("device-b")["phase"]; got != "none" {
		t.Fatalf("another device can see progress: %v", got)
	}
	owner := diskReclaimStatus("device-a")["task"].(diskReclaimState)
	if owner.TaskID != id || owner.TargetDevice != "device-a" || owner.Phase != "queued" {
		t.Fatalf("unexpected owner status: %+v", owner)
	}
	if _, err := startDiskReclaim(json.RawMessage(`{"confirm":true}`), "remote", "device-a"); err == nil {
		t.Fatal("second start accepted while first is queued")
	}
	// The fake script receives a fixed option set; browser-supplied command
	// text is never forwarded to a shell.
	for i := 0; i < 50; i++ {
		if body, err := os.ReadFile(argsFile); err == nil {
			if strings.Contains(string(body), "rm -rf") || !strings.Contains(string(body), "--target-device device-a") {
				t.Fatalf("unexpected script arguments: %s", body)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("stub was not started")
}

func TestDiskReclaimLocalDeviceTarget(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_DISK_RECLAIM_STATUS_PATH", filepath.Join(dir, "status.json"))
	stub := filepath.Join(dir, "stub.sh")
	if err := os.WriteFile(stub, []byte("#!/bin/bash\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_DISK_RECLAIM_CMD", stub)
	_, err := startDiskReclaim(json.RawMessage(`{"confirm":true,"target_device":"browser-1"}`), "local", "local")
	if err != nil {
		t.Fatal(err)
	}
	if got := diskReclaimStatus("browser-1")["phase"]; got == "none" {
		t.Fatal("local initiating browser cannot read its task")
	}
}

func TestDiskReclaimProgressFrameOmitsPrivateWorkerOutput(t *testing.T) {
	state := diskReclaimState{TaskID: "task-1", TargetDevice: "device-a", Phase: "failed",
		Error: "verification failed", VerifyOutput: "private host log and token",
		ReclaimedBytes: 123, CompactElapsedSeconds: 12.5, VhdxReducedBytes: 456}
	state.History = append(state.History, struct {
		Phase string `json:"phase"`
		At    string `json:"at"`
	}{Phase: "verifying", At: "2026-11-28T12:00:00Z"})
	frame := diskReclaimProgressFrame(state)
	if frame.T != "disk.reclaim.progress" {
		t.Fatalf("unexpected frame type: %s", frame.T)
	}
	if strings.Contains(string(frame.Data), "private host log") || strings.Contains(string(frame.Data), "device-a") {
		t.Fatalf("private worker data reached progress push: %s", frame.Data)
	}
	if !strings.Contains(string(frame.Data), `"reclaimed_bytes":123`) {
		t.Fatalf("reclaimed bytes missing: %s", frame.Data)
	}
	if !strings.Contains(string(frame.Data), `"compact_elapsed_seconds":12.5`) || !strings.Contains(string(frame.Data), `"vhdx_reduced_bytes":456`) {
		t.Fatalf("observed compact progress missing: %s", frame.Data)
	}
	if !strings.Contains(string(frame.Data), `"phase":"verifying"`) {
		t.Fatalf("phase history missing: %s", frame.Data)
	}
}

// Every device sees the latest run, even one started from the CLI (no task
// id), with a one-clause error and the disk the button would compact.
func TestDiskReclaimStatusShowsLastRunFromAnyOrigin(t *testing.T) {
	dir := t.TempDir()
	status := filepath.Join(dir, "disk-reclaim", "status.json")
	t.Setenv("WEZDECK_DISK_RECLAIM_STATUS_PATH", status)
	t.Setenv("WEZDECK_HOST_RESOURCE_STATE_DIR", dir)
	if err := os.MkdirAll(filepath.Join(dir, "disk-guard"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "disk-guard", "status.json"),
		[]byte(`{"heartbeat_at_ms":1700000000000,"guest_size_bytes":273655013376,"gap_bytes":41875931136,"vhdx_bytes":154450001920}`), 0600); err != nil {
		t.Fatal(err)
	}
	if got := diskReclaimStatus("browser-1"); got["last"] != nil || got["disk"] == nil {
		t.Fatalf("no run yet: %v", got)
	}
	cli := diskReclaimState{Phase: "failed", FailedStage: "checking_disk", DiskFailed: true,
		ResizeTargetBytes: 279172874240, UpdatedAt: "2026-12-02T13:11:05+08:00",
		Error: "the resized disk failed its check and there is no backup; WSL left stopped: wsl.exe : wsl: Failed to start\r\nline two"}
	if err := writeDiskReclaimState(cli); err != nil {
		t.Fatal(err)
	}
	got := diskReclaimStatus("browser-1")
	if got["phase"] != "none" || got["task"] != nil {
		t.Fatalf("a CLI run became this device's task: %v", got)
	}
	last := got["last"].(diskReclaimLast)
	if last.Origin != "cli" || last.Kind != "resize" || last.Phase != "failed" || last.FailedStage != "checking_disk" {
		t.Fatalf("unexpected last run: %+v", last)
	}
	if last.Error != "the resized disk failed its check and there is no backup; WSL left stopped" {
		t.Fatalf("error not shortened: %q", last.Error)
	}
	raw, _ := json.Marshal(got)
	if !strings.Contains(string(raw), `"gap_bytes":41875931136`) || strings.Contains(string(raw), "target_device") {
		t.Fatalf("unexpected reply: %s", raw)
	}

	web := diskReclaimState{TaskID: "task-1", TargetDevice: "device-a", Phase: "complete", ReclaimedBytes: 1 << 30}
	if err := writeDiskReclaimState(web); err != nil {
		t.Fatal(err)
	}
	if last := diskReclaimStatus("device-b")["last"].(diskReclaimLast); last.Origin != "web" || last.Kind != "compact" {
		t.Fatalf("another device's run: %+v", last)
	}
	if owner := diskReclaimStatus("device-a"); owner["task"] == nil || owner["last"] == nil {
		t.Fatalf("owner lost its task: %v", owner)
	}
}
