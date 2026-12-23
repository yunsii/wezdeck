package main

// dropReplacedJobLocked removes the failed job a retry replaces. Only a
// failed job: a running one still owns its worktree and outbox record.
// Caller holds newJobsMu.
func dropReplacedJobLocked(newID, replaces string) bool {
	r := newJobs[replaces]
	if r == nil || replaces == newID || r.Stage != "failed" {
		return false
	}
	delete(newJobs, replaces)
	return true
}
