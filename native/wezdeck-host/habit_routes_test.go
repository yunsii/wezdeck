package main

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

// The habit reads route to internal/habit, and its writes need a signed
// device (internal/habit tests the handlers themselves).
func TestHabitRoutes(t *testing.T) {
	t.Setenv("WEZDECK_HABIT_SNAPSHOT_DIR", t.TempDir())
	t.Setenv("WEZDECK_HABIT_SYSTEMD_DIR", filepath.Join(t.TempDir(), "systemd"))
	for _, action := range []string{"habit.weekly", "habit.schedule.status"} {
		if _, known, _ := readRPC(action, json.RawMessage(`{"period":"this"}`)); !known {
			t.Errorf("%s is not routed", action)
		}
	}
	for _, action := range []string{"habit.refresh", "habit.schedule.update", "schedule.control"} {
		if !signedActions[action] {
			t.Errorf("%s must require a device signature", action)
		}
	}
}
