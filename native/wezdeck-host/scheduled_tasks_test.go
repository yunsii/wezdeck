package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setupScheduledTaskCommands(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	source := filepath.Join(dir, "crontab.source")
	installed := filepath.Join(dir, "crontab.installed")
	contents := "PATH=/usr/bin:/bin\n# Morning reminder\n10 9 * * 1-5 /repo/reminder.sh 'Hello'\n# Cleanup\n*/30 * * * * /repo/cleanup.sh --safe\n"
	for _, path := range []string{source, installed} {
		if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	log := filepath.Join(dir, "systemctl.log")
	systemctl := filepath.Join(dir, "systemctl")
	command := `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$MOCK_SCHEDULE_LOG"
scope=system
if [[ "${1:-}" == --user ]]; then scope=user; shift; fi
case "$1" in
  list-unit-files)
    if [[ "$scope" == user ]]; then
      printf '[{"unit_file":"wezdeck-habit-snapshot.timer","state":"enabled"},{"unit_file":"wezterm-disk-guard.timer","state":"disabled"},{"unit_file":"static-probe.timer","state":"static"}]\n'
    else
      printf '[{"unit_file":"apt-daily.timer","state":"enabled"}]\n'
    fi ;;
  list-timers)
    if [[ "$scope" == user ]]; then
      printf '[{"unit":"wezdeck-habit-snapshot.timer","activates":"wezdeck-habit-snapshot.service","next":1795840200000000,"last":0}]\n'
    else
      printf '[{"unit":"apt-daily.timer","activates":"apt-daily.service","next":1795840200000000,"last":1795836600000000}]\n'
    fi ;;
  show)
    case "$2" in
      *.timer) printf 'Description=%s\nActiveState=active\nUnit=%s\n' "$2" "${2%.timer}.service" ;;
      *.service) printf 'Result=success\n' ;;
    esac ;;
  enable|disable|start) ;;
  *) exit 2 ;;
esac
`
	crontab := filepath.Join(dir, "crontab")
	cronCommand := `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == -l ]]; then cat "$MOCK_CRONTAB_INSTALLED"; else cp "$1" "$MOCK_CRONTAB_INSTALLED"; fi
`
	for path, body := range map[string]string{systemctl: command, crontab: cronCommand} {
		if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("WEZDECK_SCHEDULE_SYSTEMCTL", systemctl)
	t.Setenv("WEZDECK_SCHEDULE_CRONTAB", crontab)
	t.Setenv("WEZDECK_SCHEDULE_CRON_SOURCE", source)
	t.Setenv("MOCK_SCHEDULE_LOG", log)
	t.Setenv("MOCK_CRONTAB_INSTALLED", installed)
	t.Setenv("WEZDECK_SCHEDULE_FE1_URL", "off")
	return source, installed
}

func TestScheduledFe1StatusIsReadOnly(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`[{"kind":"flows.run","rule":"every five minutes","health":"ok","lastStatus":"ok","lastEndedAt":"2026-11-29T00:32:43Z"}]`))
	}))
	defer server.Close()
	t.Setenv("WEZDECK_SCHEDULE_FE1_URL", server.URL)
	items, available := readFe1Schedule()
	if !available || len(items) != 1 || items[0].Kind != "flows.run" || items[0].Last == "" {
		t.Fatalf("fe1 status: available=%t items=%#v", available, items)
	}
	if _, err := controlScheduledTask(json.RawMessage(`{"kind":"fe1","id":"flows.run","op":"run_now"}`)); err == nil {
		t.Fatal("external schedule was writable")
	}
}

func TestScheduledTasksInventoryAndControls(t *testing.T) {
	source, installed := setupScheduledTaskCommands(t)
	result, known, err := readRPC("schedule.list", json.RawMessage("{}"))
	if err != nil || !known {
		t.Fatalf("schedule.list: known=%v err=%v", known, err)
	}
	inventory := result.(map[string]any)
	user := inventory["user_timers"].([]scheduledTimer)
	system := inventory["system_timers"].([]scheduledTimer)
	cron := inventory["cron"].([]scheduledCron)
	if len(user) != 3 || len(system) != 1 || len(cron) != 2 || !inventory["cron_synced"].(bool) {
		t.Fatalf("inventory: %#v", inventory)
	}
	if user[1].Next == "" || user[2].Enabled || user[0].Manageable || !system[0].Enabled {
		t.Fatalf("timer status: user=%#v system=%#v", user, system)
	}
	if !signedActions["schedule.control"] {
		t.Fatal("schedule.control must require a signed device write")
	}
	if _, err := controlScheduledTask(json.RawMessage(`{"kind":"timer","id":"apt-daily.timer","op":"set_enabled","enabled":false}`)); err == nil {
		t.Fatal("system timer was writable")
	}
	if _, err := controlScheduledTask(json.RawMessage(`{"kind":"timer","id":"static-probe.timer","op":"set_enabled","enabled":true}`)); err == nil {
		t.Fatal("static timer was writable")
	}
	if _, err := controlScheduledTask(json.RawMessage(`{"kind":"timer","id":"../apt-daily.timer","op":"run_now"}`)); err == nil {
		t.Fatal("invalid timer name was accepted")
	}
	if _, err := controlScheduledTask(json.RawMessage(`{"kind":"timer","id":"wezterm-disk-guard.timer","op":"set_enabled","enabled":true}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := controlScheduledTask(json.RawMessage(`{"kind":"timer","id":"wezdeck-habit-snapshot.timer","op":"run_now"}`)); err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(filepath.Join(filepath.Dir(source), "systemctl.log"))
	if err != nil || !strings.Contains(string(log), "--user enable --now wezterm-disk-guard.timer") ||
		!strings.Contains(string(log), "--user start --no-block wezdeck-habit-snapshot.service") {
		t.Fatalf("timer commands: %s %v", log, err)
	}
	request := `{"kind":"cron","id":"` + cron[0].ID + `","op":"set_enabled","enabled":false}`
	if _, err := controlScheduledTask(json.RawMessage(request)); err != nil {
		t.Fatal(err)
	}
	updated, err := os.ReadFile(source)
	if err != nil || !strings.Contains(string(updated), "# wezdeck-disabled 10 9 * * 1-5 /repo/reminder.sh") ||
		!strings.Contains(string(updated), "*/30 * * * * /repo/cleanup.sh --safe") {
		t.Fatalf("cron source: %s %v", updated, err)
	}
	installedText, _ := os.ReadFile(installed)
	if string(updated) != string(installedText) {
		t.Fatal("installed cron differs after update")
	}
}

func TestScheduledCronEmptyListIsArray(t *testing.T) {
	jobs := parseCronJobs("PATH=/usr/bin:/bin\n# no jobs\n")
	data, err := json.Marshal(jobs)
	if err != nil || string(data) != "[]" {
		t.Fatalf("empty cron list: %s %v", data, err)
	}
}

func TestScheduledCronRejectsSourceDrift(t *testing.T) {
	source, installed := setupScheduledTaskCommands(t)
	jobs := parseCronJobs("10 9 * * 1-5 /repo/reminder.sh 'Hello'\n")
	if len(jobs) != 1 {
		t.Fatalf("cron parse: %#v", jobs)
	}
	if err := os.WriteFile(installed, []byte("0 8 * * * /other/job\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := changeCronJob(jobs[0].ID, false); err == nil {
		t.Fatal("drifted crontab was overwritten")
	}
	contents, _ := os.ReadFile(source)
	if strings.Contains(string(contents), "wezdeck-disabled") {
		t.Fatal("source changed despite installed drift")
	}
}

func TestScheduledCronRestoresSourceWhenInstallFails(t *testing.T) {
	source, installed := setupScheduledTaskCommands(t)
	old, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	failed := filepath.Join(filepath.Dir(source), "failing-crontab")
	if err := os.WriteFile(failed, []byte("#!/bin/sh\n[ \"$1\" = -l ] && { cat \"$MOCK_CRONTAB_INSTALLED\"; exit 0; }\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_SCHEDULE_CRONTAB", failed)
	jobs := parseCronJobs(string(old))
	if err := changeCronJob(jobs[0].ID, false); err == nil {
		t.Fatal("failed crontab install reported success")
	}
	got, _ := os.ReadFile(source)
	active, _ := os.ReadFile(installed)
	if string(got) != string(old) || string(active) != string(old) {
		t.Fatal("failed install changed source or installed crontab")
	}
}
