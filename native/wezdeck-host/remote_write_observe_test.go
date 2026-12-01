package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func TestRunWriteLogsClientOperationWithoutMessage(t *testing.T) {
	op := "446fe9df-83f7-41ea-b7a9-acbf390a92e6"
	var lines []string
	logf := func(event, format string, args ...any) {
		lines = append(lines, event+" "+fmt.Sprintf(format, args...))
	}
	args, _ := json.Marshal(map[string]string{
		"id": "invalid id", "text": "private message", "client_op": op,
	})
	_, err := runWrite("send", args, "local", "local", logf)
	if err == nil || len(lines) != 1 || !strings.Contains(lines[0], "op_id="+op) {
		t.Fatalf("missing correlated failure: err=%v lines=%v", err, lines)
	}
	if strings.Contains(lines[0], "private message") {
		t.Fatal("message body leaked into write log")
	}
}

func TestRunWriteLogsAndPersistsLocalClientWithoutMessage(t *testing.T) {
	t.Setenv("WEZDECK_REMOTE_DEVICES", filepath.Join(t.TempDir(), "devices.json"))
	op := "10459572-3407-4cd1-b9ae-223ce3516f9d"
	var lines []string
	logf := func(event, format string, args ...any) {
		lines = append(lines, event+" "+fmt.Sprintf(format, args...))
	}
	args, _ := json.Marshal(map[string]string{
		"id": "invalid id", "text": "private message", "client_op": op,
	})
	client := writeClient{Origin: "https://wezdeck.yuns.love", Agent: "TestBrowser/1.0"}
	_, err := runWriteWithSource("send", args, "local", "local", client, logf)
	if err == nil || len(lines) != 1 {
		t.Fatalf("unexpected write result: err=%v lines=%v", err, lines)
	}
	for _, field := range []string{"op_id=" + op, `client_origin="https://wezdeck.yuns.love"`, `client_agent="TestBrowser/1.0"`} {
		if !strings.Contains(lines[0], field) {
			t.Fatalf("missing %s in local write log: %s", field, lines[0])
		}
	}
	if strings.Contains(lines[0], "private message") {
		t.Fatal("message body leaked into local write log")
	}
	status, statusErr := readWriteReceipt("local", args)
	if statusErr != nil {
		t.Fatal(statusErr)
	}
	receipt := status.(map[string]any)
	if receipt["client_origin"] != client.Origin || receipt["client_agent"] != client.Agent {
		t.Fatalf("local client was not persisted with the write receipt: %#v", receipt)
	}
}

func TestRunWriteWithoutClientOperationKeepsExistingLogShape(t *testing.T) {
	var line string
	args, _ := json.Marshal(map[string]string{"id": "invalid id", "text": "private message"})
	_, _ = runWrite("send", args, "webrtc", "test-device", func(event, format string, values ...any) {
		line = event + " " + fmt.Sprintf(format, values...)
	})
	if strings.Contains(line, "op_id=") {
		t.Fatalf("unexpected client operation in remote write log: %s", line)
	}
}
