package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteReceiptSurvivesRetry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	t.Setenv("WEZDECK_REMOTE_DEVICES", path)
	op := "11111111-1111-4111-8111-111111111111"
	args := json.RawMessage(`{"client_op":"` + op + `","key":"bad"}`)
	first, replay, err := beginWriteReceipt("device-a", op, "key", args)
	if err != nil || replay || first.Status != "started" {
		t.Fatalf("first receipt: %+v replay=%t err=%v", first, replay, err)
	}
	other, err := readWriteReceipt("device-b", json.RawMessage(`{"client_op":"`+op+`"}`))
	if err != nil || other.(map[string]any)["status"] != "unknown" {
		t.Fatal(err)
	}
	if _, err := runWrite("key", args, "test", "device-a", func(string, string, ...any) {}); err == nil || !strings.Contains(err.Error(), "write result pending") {
		t.Fatalf("started write should not execute again: %v", err)
	}
	if err := finishWriteReceipt("device-a", op, map[string]any{"ok": true}, nil); err != nil {
		t.Fatal(err)
	}
	result, err := runWrite("key", args, "test", "device-a", func(string, string, ...any) {})
	if err != nil || result.(map[string]any)["ok"] != true {
		t.Fatalf("completed write should replay: %v, %v", result, err)
	}
	if _, _, err := beginWriteReceipt("device-a", op, "key", json.RawMessage(`{"key":"other"}`)); err == nil {
		t.Fatal("same op with different args must be rejected")
	}
	info, err := os.Stat(filepath.Join(filepath.Dir(path), "remote-write-results.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("receipt permissions: %v, %v", info, err)
	}
}

func TestDiscardPreExecutionReceiptAllowsRetry(t *testing.T) {
	t.Setenv("WEZDECK_REMOTE_DEVICES", filepath.Join(t.TempDir(), "devices.json"))
	op := "22222222-2222-4222-8222-222222222222"
	args := json.RawMessage(`{"client_op":"` + op + `"}`)
	if _, _, err := beginWriteReceipt("device-a", op, "send", args); err != nil {
		t.Fatal(err)
	}
	if err := discardWriteReceipt("device-a", op); err != nil {
		t.Fatal(err)
	}
	_, replay, err := beginWriteReceipt("device-a", op, "send", args)
	if err != nil || replay {
		t.Fatalf("pre-execution retry was blocked: replay=%t err=%v", replay, err)
	}
}

func TestDeskRetryPatternOnlyMatchesThePreExecutionGuard(t *testing.T) {
	for _, message := range []string{"retry in 7s", "someone typed at the desk 2s ago; retry in 7s"} {
		if !deskRetryPattern.MatchString(message) {
			t.Fatalf("guard message not recognized: %q", message)
		}
	}
	if deskRetryPattern.MatchString("ticket submitted; retry in 7s") {
		t.Fatal("an external post-execution error must keep its receipt")
	}
}

func TestWriteStatusIsScopedToTheApprovedDevice(t *testing.T) {
	t.Setenv("WEZDECK_REMOTE_DEVICES", filepath.Join(t.TempDir(), "devices.json"))
	t.Setenv("WEZDECK_RELAY_OPEN_READS", "1")
	t.Setenv("WEZDECK_ATTENTION_FILE", filepath.Join(t.TempDir(), "attention.json"))
	op := "33333333-3333-4333-8333-333333333333"
	args := json.RawMessage(`{"client_op":"` + op + `"}`)
	if _, _, err := beginWriteReceipt("device-a", op, "key", args); err != nil {
		t.Fatal(err)
	}
	if err := finishWriteReceipt("device-a", op, map[string]any{"ok": true}, nil); err != nil {
		t.Fatal(err)
	}
	r := &relay{authed: map[string]string{"client-a": "device-a", "client-b": "device-b"}}
	read := func(cid string) map[string]any {
		out, err := dispatchRPC(relayFrame{Cid: cid, Action: "write.status", Args: args}, "test", r)
		if err != nil {
			t.Fatal(err)
		}
		return out.(map[string]any)
	}
	if read("client-a")["status"] != "done" || read("client-b")["status"] != "unknown" {
		t.Fatal("write status crossed device boundary")
	}
}
