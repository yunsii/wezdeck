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

func TestWebInputMetricsSignedWriteAndSummary(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "events.ndjson")
	t.Setenv("WEZDECK_WEB_INPUT_METRICS_FILE", path)
	t.Setenv("WEZDECK_REMOTE_DEVICES", filepath.Join(root, "devices.json"))
	op := "12345678-1234-4234-8234-123456789012"
	payload := json.RawMessage(`{"client_op":"` + op + `","form_factor":"mobile","scope":"session","direct_chars":5,"pasted_chars":11,"composition_chars":2,"pasted_images":1,"submissions":1}`)
	logf := func(string, string, ...any) {}
	for i := 0; i < 2; i++ {
		if _, err := runWrite("input.metrics.record", payload, "webrtc", "approved-phone", logf); err != nil {
			t.Fatal(err)
		}
	}
	lines := strings.Split(strings.TrimSpace(string(mustReadWebInput(t, path))), "\n")
	if len(lines) != 1 {
		t.Fatalf("expected one durable event after receipt replay, got %d", len(lines))
	}
	if strings.Contains(lines[0], "text") || !strings.Contains(lines[0], `"device":"approved-phone"`) {
		t.Fatalf("record must contain authenticated device and no text: %s", lines[0])
	}
	summary, known, err := readRPC("input.metrics", json.RawMessage(`{"period":"this"}`))
	if err != nil || !known {
		t.Fatalf("readRPC: known=%t err=%v", known, err)
	}
	data := summary.(map[string]any)
	mobile := data["mobile"].(*webInputCounts)
	if mobile.DirectChars != 5 || mobile.PastedChars != 11 || mobile.CompositionChars != 2 || mobile.PastedImages != 1 || mobile.Submissions != 1 {
		t.Fatalf("unexpected mobile totals: %+v", mobile)
	}
	if len(data["devices"].([]webInputDevice)) != 1 {
		t.Fatalf("expected one device: %+v", data["devices"])
	}
	offlineOp := "12345678-1234-4234-8234-123456789013"
	offlineAt := time.Now().AddDate(0, 0, -7).UnixMilli()
	offline := json.RawMessage(`{"client_op":"` + offlineOp + `","form_factor":"mobile","scope":"ticket","at_ms":` + fmt.Sprint(offlineAt) + `,"direct_chars":2,"submissions":1}`)
	if _, err := recordWebInputMetrics(offline, "approved-phone"); err != nil {
		t.Fatal(err)
	}
	desktopOp := "12345678-1234-4234-8234-123456789014"
	desktop := json.RawMessage(`{"client_op":"` + desktopOp + `","form_factor":"desktop","scope":"session","direct_chars":4,"submissions":1}`)
	if _, err := recordWebInputMetrics(desktop, "approved-phone"); err != nil {
		t.Fatal(err)
	}
	var delayed webInputRecord
	if err := json.Unmarshal([]byte(strings.Split(strings.TrimSpace(string(mustReadWebInput(t, path))), "\n")[1]), &delayed); err != nil {
		t.Fatal(err)
	}
	if delayed.At != offlineAt || delayed.TimeSource != "client" || delayed.ReceivedAt <= delayed.At {
		t.Fatalf("offline event time was not retained: %+v", delayed)
	}
	last14, err := readWebInputMetrics(json.RawMessage(`{"period":"14d"}`))
	if err != nil || last14.(map[string]any)["mobile"].(*webInputCounts).DirectChars != 7 {
		t.Fatalf("offline event missing from 14-day summary: %v %v", last14, err)
	}
	if last14.(map[string]any)["desktop"].(*webInputCounts).DirectChars != 4 ||
		len(last14.(map[string]any)["devices"].([]webInputDevice)) != 2 {
		t.Fatalf("same device's mobile and desktop activity was merged: %+v", last14)
	}
	if _, err := recordWebInputMetrics(json.RawMessage(`{"client_op":"`+op+`","scope":"session","form_factor":"mobile","direct_chars":1,"submissions":1,"text":"secret"}`), "approved-phone"); err == nil {
		t.Fatal("accepted raw text in input metrics")
	}
}

func TestWebInputWindow(t *testing.T) {
	now := time.Date(2026, time.November, 29, 12, 0, 0, 0, time.Local)
	thisStart, _, err := webInputWindow("this", now)
	if err != nil || thisStart.Day() != 23 {
		t.Fatalf("this week start: %v %v", thisStart, err)
	}
	lastStart, lastEnd, err := webInputWindow("last", now)
	if err != nil || lastStart.Day() != 16 || lastEnd.Day() != 23 {
		t.Fatalf("last week window: %v..%v %v", lastStart, lastEnd, err)
	}
	if _, _, err := webInputWindow("unknown", now); err == nil {
		t.Fatal("accepted unknown period")
	}
}

func mustReadWebInput(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
