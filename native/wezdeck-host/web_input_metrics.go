package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

type webInputCounts struct {
	DirectChars      int `json:"direct_chars"`
	PastedChars      int `json:"pasted_chars"`
	CompositionChars int `json:"composition_chars"`
	OtherChars       int `json:"other_chars"`
	PastedImages     int `json:"pasted_images"`
	SelectedImages   int `json:"selected_images"`
	Submissions      int `json:"submissions"`
}

func (c *webInputCounts) add(other webInputCounts) {
	c.DirectChars += other.DirectChars
	c.PastedChars += other.PastedChars
	c.CompositionChars += other.CompositionChars
	c.OtherChars += other.OtherChars
	c.PastedImages += other.PastedImages
	c.SelectedImages += other.SelectedImages
	c.Submissions += other.Submissions
}

type webInputRecord struct {
	ClientOp   string `json:"client_op"`
	Device     string `json:"device"`
	FormFactor string `json:"form_factor"`
	Scope      string `json:"scope"`
	At         int64  `json:"at_ms"`
	ReceivedAt int64  `json:"received_at_ms"`
	TimeSource string `json:"time_source"`
	webInputCounts
}

type webInputDevice struct {
	ID         string         `json:"id"`
	FormFactor string         `json:"form_factor"`
	Counts     webInputCounts `json:"counts"`
}

type webInputRequest struct {
	ClientOp   string `json:"client_op"`
	FormFactor string `json:"form_factor"`
	Scope      string `json:"scope"`
	At         int64  `json:"at_ms"`
	webInputCounts
}

func webInputMetricsPath() string {
	if path := os.Getenv("WEZDECK_WEB_INPUT_METRICS_FILE"); path != "" {
		return path
	}
	state := os.Getenv("XDG_STATE_HOME")
	if state == "" {
		home, _ := os.UserHomeDir()
		state = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(state, "wezterm-runtime", "state", "web-input", "events.ndjson")
}

func recordWebInputMetrics(args json.RawMessage, device string) (any, error) {
	var request webInputRequest
	decoder := json.NewDecoder(bytes.NewReader(args))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		return nil, err
	}
	if !clientOpPattern.MatchString(request.ClientOp) {
		return nil, errors.New("invalid input metrics operation id")
	}
	if request.Scope != "session" && request.Scope != "ticket" {
		return nil, errors.New("invalid input metrics scope")
	}
	if request.FormFactor != "mobile" && request.FormFactor != "desktop" {
		return nil, errors.New("invalid input metrics form factor")
	}
	values := []int{
		request.DirectChars, request.PastedChars, request.CompositionChars,
		request.OtherChars, request.PastedImages, request.SelectedImages,
	}
	total := 0
	for _, value := range values {
		if value < 0 || value > 100_000 {
			return nil, errors.New("input metrics count is out of range")
		}
		total += value
	}
	if total == 0 {
		return nil, errors.New("empty input metrics")
	}
	if request.Submissions != 1 {
		return nil, errors.New("input metrics must describe one submitted composer entry")
	}
	now := time.Now()
	eventAt := now.UnixMilli()
	timeSource := "host"
	if clientAt := time.UnixMilli(request.At); request.At > 0 &&
		!clientAt.Before(now.AddDate(0, 0, -30)) && !clientAt.After(now.Add(5*time.Minute)) {
		eventAt = request.At
		timeSource = "client"
	}
	record := webInputRecord{
		ClientOp: request.ClientOp, Device: device, FormFactor: request.FormFactor,
		Scope: request.Scope, At: eventAt, ReceivedAt: now.UnixMilli(),
		TimeSource: timeSource, webInputCounts: request.webInputCounts,
	}
	path := webInputMetricsPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	line, err := json.Marshal(record)
	if err != nil {
		return nil, err
	}
	if _, err := file.Write(append(line, '\n')); err != nil {
		return nil, err
	}
	if err := file.Sync(); err != nil {
		return nil, err
	}
	return map[string]any{"recorded": true}, nil
}

func webInputWindow(period string, now time.Time) (time.Time, time.Time, error) {
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	monday := day.AddDate(0, 0, -(int(day.Weekday())+6)%7)
	switch period {
	case "this":
		return monday, now, nil
	case "last":
		return monday.AddDate(0, 0, -7), monday, nil
	case "14d":
		return day.AddDate(0, 0, -13), now, nil
	default:
		return time.Time{}, time.Time{}, errors.New("unknown input metrics period")
	}
}

func readWebInputMetrics(args json.RawMessage) (any, error) {
	var request struct {
		Period string `json:"period"`
	}
	if err := json.Unmarshal(args, &request); err != nil {
		return nil, err
	}
	return summarizeWebInputMetrics(webInputMetricsPath(), request.Period, time.Now())
}

func summarizeWebInputMetrics(path, period string, now time.Time) (any, error) {
	start, end, err := webInputWindow(period, now)
	if err != nil {
		return nil, err
	}
	totals := webInputCounts{}
	byForm := map[string]*webInputCounts{"mobile": {}, "desktop": {}}
	byDevice := map[string]*webInputDevice{}
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return webInputSummary(period, start, end, totals, byForm, byDevice), nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil || info.Size() > 16<<20 {
		return nil, fmt.Errorf("input metrics file is unavailable or too large")
	}
	seen := map[string]bool{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		var row webInputRecord
		if json.Unmarshal(scanner.Bytes(), &row) != nil {
			continue
		}
		at := time.UnixMilli(row.At)
		key := row.Device + "/" + row.ClientOp
		if at.Before(start) || !at.Before(end) || seen[key] || byForm[row.FormFactor] == nil {
			continue
		}
		seen[key] = true
		totals.add(row.webInputCounts)
		byForm[row.FormFactor].add(row.webInputCounts)
		deviceKey := row.Device + "|" + row.FormFactor
		if byDevice[deviceKey] == nil {
			byDevice[deviceKey] = &webInputDevice{ID: row.Device, FormFactor: row.FormFactor}
		}
		byDevice[deviceKey].Counts.add(row.webInputCounts)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return webInputSummary(period, start, end, totals, byForm, byDevice), nil
}

func webInputSummary(period string, start, end time.Time, totals webInputCounts,
	byForm map[string]*webInputCounts, byDevice map[string]*webInputDevice) map[string]any {
	devices := make([]webInputDevice, 0, len(byDevice))
	for _, device := range byDevice {
		devices = append(devices, *device)
	}
	sort.Slice(devices, func(i, j int) bool {
		if devices[i].ID == devices[j].ID {
			return devices[i].FormFactor < devices[j].FormFactor
		}
		return devices[i].ID < devices[j].ID
	})
	return map[string]any{
		"available": true, "period": period,
		"window": map[string]string{"start": start.Format("2006-01-02"), "end": end.Format("2006-01-02")},
		"totals": totals, "mobile": byForm["mobile"], "desktop": byForm["desktop"], "devices": devices,
	}
}
