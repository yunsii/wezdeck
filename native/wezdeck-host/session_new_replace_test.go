package main

import (
	"testing"
	"time"
)

func TestRetryReplacesOnlyTheFailedJob(t *testing.T) {
	newJobsMu.Lock()
	saved := newJobs
	now := time.Now()
	newJobs = map[string]*newSessionJob{
		"old":     {ID: "old", Stage: "failed", at: now, finishedAt: now},
		"running": {ID: "running", Stage: "creating", at: now},
		"new":     {ID: "new", Stage: "creating", at: now},
	}
	newJobsMu.Unlock()
	t.Cleanup(func() {
		newJobsMu.Lock()
		newJobs = saved
		newJobsMu.Unlock()
	})

	newJobsMu.Lock()
	running := dropReplacedJobLocked("new", "running")
	self := dropReplacedJobLocked("new", "new")
	missing := dropReplacedJobLocked("new", "")
	failed := dropReplacedJobLocked("new", "old")
	newJobsMu.Unlock()
	if running || self || missing {
		t.Fatalf("dropped a job that is not a failed predecessor: running=%t self=%t missing=%t", running, self, missing)
	}
	if !failed {
		t.Fatal("failed job was not replaced")
	}

	listed := map[string]bool{}
	for _, j := range activeNewSessionJobsFor(nil) {
		listed[j.ID] = true
	}
	if listed["old"] || !listed["running"] || !listed["new"] {
		t.Fatalf("session list after retry: %v", listed)
	}
}
