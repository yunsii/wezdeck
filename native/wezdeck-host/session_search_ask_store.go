package main

// The agent searches (session.search.ask), one private file each under
// session-asks/ beside the catalog: the page may close, reload or reach the
// other host process (relay / local) and still collect the answer. A file
// keeps the agent's picks, not the rows: rows are rebuilt from the catalog on
// every read, so a kept answer shows today's title and open state.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

const (
	// the same question within this answers from the file (the page says how
	// old it is and offers a fresh run); the catalog refreshes every ~30 s,
	// so requiring an unchanged one never reused anything
	askReuse = 24 * time.Hour
	// "found nothing" is worth another try sooner
	askReuseEmpty = 10 * time.Minute
	askKeep       = 7 * 24 * time.Hour
	askKeepMax    = 50
)

type askPick struct {
	Key string `json:"key"`
	Why string `json:"why,omitempty"`
}

type askRecord struct {
	Job        string    `json:"job"`
	Query      string    `json:"q"` // normalized
	Stage      string    `json:"stage"`
	Picks      []askPick `json:"picks,omitempty"`
	Candidates int       `json:"candidates"`
	Provider   string    `json:"provider,omitempty"`
	Error      string    `json:"error,omitempty"`
	CreatedAt  int64     `json:"created_at"`
	Ms         int64     `json:"ms,omitempty"`
	Pid        int       `json:"pid"`
}

var askJobID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

func askDir() string { return filepath.Join(filepath.Dir(catalogPath()), "session-asks") }

func (r askRecord) age() time.Duration { return time.Since(time.UnixMilli(r.CreatedAt)) }

// settle: a running search whose host process is gone will never answer.
func (r askRecord) settle() askRecord {
	if r.Stage != "running" {
		return r
	}
	gone := r.Pid <= 0 || errors.Is(syscall.Kill(r.Pid, 0), syscall.ESRCH)
	if gone || r.age() > askTimeout+30*time.Second {
		r.Stage, r.Error = "failed", "the search was interrupted (the host service restarted)"
	}
	return r
}

func (r askRecord) reusable() bool {
	switch {
	case r.Stage == "running":
		return true
	case r.Stage != "done":
		return false
	case len(r.Picks) == 0:
		return r.age() < askReuseEmpty
	}
	return r.age() < askReuse
}

func writeAskRecord(r askRecord) error {
	dir := askDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	body, err := json.Marshal(r)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".ask-*.tmp") // 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(body)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, r.Job+".json"))
}

func readAskRecord(job string) (askRecord, bool) {
	var r askRecord
	if !askJobID.MatchString(job) {
		return r, false
	}
	body, err := os.ReadFile(filepath.Join(askDir(), job+".json"))
	if err != nil || json.Unmarshal(body, &r) != nil || r.Job != job {
		return askRecord{}, false
	}
	return r.settle(), true
}

// listAskRecords: newest first; drops what is past keeping.
func listAskRecords() []askRecord {
	files, _ := os.ReadDir(askDir())
	records := make([]askRecord, 0, len(files))
	for _, file := range files {
		job, ok := strings.CutSuffix(file.Name(), ".json")
		if !ok {
			continue
		}
		if r, ok := readAskRecord(job); ok {
			records = append(records, r)
		}
	}
	sort.Slice(records, func(i, j int) bool { return records[i].CreatedAt > records[j].CreatedAt })
	kept := records[:0]
	for i, r := range records {
		if r.Stage != "running" && (i >= askKeepMax || r.age() > askKeep) {
			_ = os.Remove(filepath.Join(askDir(), r.Job+".json"))
			continue
		}
		kept = append(kept, r)
	}
	return kept
}

// askItems rebuilds the picks' rows from the catalog; a conversation deleted
// since is left out.
func askItems(picks []askPick) []askMatch {
	if len(picks) == 0 {
		return nil
	}
	entries, _, _ := catalogSnapshot()
	picked := make(map[string]catalogEntry, len(picks))
	for _, pick := range picks {
		if entry, ok := entries[pick.Key]; ok {
			picked[pick.Key] = entry
		}
	}
	live, _ := liveSessions()
	rows := map[string]catalogSearchItem{}
	for _, c := range catalogCandidates(picked, live, func(catalogEntry) (int, string) { return 1, "" }) {
		rows[c.Item.Key] = c.Item
	}
	items := make([]askMatch, 0, len(picks))
	for _, pick := range picks {
		if row, ok := rows[pick.Key]; ok {
			items = append(items, askMatch{catalogSearchItem: row, Why: pick.Why})
		}
	}
	return groupAskBySession(items, live)
}
