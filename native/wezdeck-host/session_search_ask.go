package main

// 让 agent 找 (session.search.ask): a search in your own words. Keyword
// search needs a word that is in the title, a task or a path; this hands
// every search candidate's metadata (date, repository and its aliases, title,
// task timeline, a request excerpt) to one single-shot agent, which picks the
// conversations that fit and says why. A job like session.open: the write
// answers a handle, session.search.ask.job reports running / done / failed;
// jobs live on disk (session_search_ask_store.go).
// The host CLI runs through scripts/runtime/session-search-ask.sh →
// skills/adversarial-review/lib/provider.sh (read-only).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

const (
	askTimeout = 120 * time.Second
	// the newest conversations the agent reads: ~250 bytes each
	askMaxCandidates = 400
	askMaxMatches    = 8
	askMaxRunning    = 2
)

type askMatch struct {
	catalogSearchItem
	Why string `json:"why,omitempty"`
}

// askJob: what the page polls — the record with its rows filled in.
type askJob struct {
	Job        string     `json:"job"`
	Stage      string     `json:"stage"` // running | done | failed
	Items      []askMatch `json:"items,omitempty"`
	Candidates int        `json:"candidates"`
	Provider   string     `json:"provider,omitempty"`
	Error      string     `json:"error,omitempty"`
	CreatedAt  int64      `json:"created_at"`
	Ms         int64      `json:"ms,omitempty"`
}

// askStart: one start at a time, so the same question asked twice at once
// does not run twice.
var askStart sync.Mutex

// runSessionAskFunc is injectable for tests.
var runSessionAskFunc = runSessionAskCLI

func normalizeAskQuery(q string) string {
	return strings.ToLower(strings.Join(strings.Fields(q), " "))
}

func startSessionAsk(args json.RawMessage) (any, error) {
	var request struct {
		Query string `json:"q"`
		// Fresh: ask again even when a kept answer would do
		Fresh bool `json:"fresh"`
	}
	if json.Unmarshal(args, &request) != nil {
		return nil, errors.New("session.search.ask: bad arguments")
	}
	request.Query = strings.TrimSpace(request.Query)
	if request.Query == "" || len([]rune(request.Query)) > 300 {
		return nil, errors.New("session.search.ask: say what you are looking for (up to 300 characters)")
	}
	entries, _, _ := catalogSnapshot()
	key := normalizeAskQuery(request.Query)
	askStart.Lock()
	defer askStart.Unlock()
	running := 0
	for _, prior := range listAskRecords() {
		if prior.Query == key && prior.reusable() && (!request.Fresh || prior.Stage == "running") {
			hostlog.Logf("session_search_ask", "outcome=reused stage=%s q_chars=%d age_ms=%d",
				prior.Stage, len([]rune(request.Query)), prior.age().Milliseconds())
			return map[string]any{"v": 1, "ok": true, "job": prior.Job}, nil
		}
		if prior.Stage == "running" {
			running++
		}
	}
	if running >= askMaxRunning {
		return nil, errors.New("session.search.ask: two searches are already running; try again when one finishes")
	}
	record := askRecord{Job: newDiagID(), Query: key, Stage: "running",
		CreatedAt: time.Now().UnixMilli(), Pid: os.Getpid()}
	if err := writeAskRecord(record); err != nil {
		return nil, fmt.Errorf("session.search.ask: %w", err)
	}
	go runSessionAsk(record, request.Query, entries)
	return map[string]any{"v": 1, "ok": true, "job": record.Job}, nil
}

func sessionAskStatus(args json.RawMessage) (any, error) {
	var request struct {
		Job string `json:"job"`
	}
	if json.Unmarshal(args, &request) != nil || len(request.Job) > 100 {
		return nil, errors.New("session.search.ask.job: bad arguments")
	}
	r, ok := readAskRecord(request.Job)
	if !ok {
		return nil, errors.New("session.search.ask.job: job not found")
	}
	return map[string]any{"v": 1, "ok": true, "job": askJob{Job: r.Job, Stage: r.Stage,
		Items: askItems(r.Picks), Candidates: r.Candidates, Provider: r.Provider,
		Error: r.Error, CreatedAt: r.CreatedAt, Ms: r.Ms}}, nil
}

func runSessionAsk(record askRecord, query string, entries map[string]catalogEntry) {
	started := time.Now()
	live, _ := liveSessions()
	aliases := repoAliases()
	candidates := catalogCandidates(entries, live, func(catalogEntry) (int, string) { return 1, "" })
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].Entry.At > candidates[j].Entry.At })
	if len(candidates) > askMaxCandidates {
		candidates = candidates[:askMaxCandidates]
	}
	input := buildSessionAskInput(query, candidates, aliases, time.Now())
	ctx, cancel := context.WithTimeout(context.Background(), askTimeout)
	defer cancel()
	raw, provider, err := runSessionAskFunc(ctx, input)
	var items []askMatch
	if err == nil {
		items, err = parseSessionAskOutput(raw, candidates)
	}
	ms := time.Since(started).Milliseconds()
	record.Candidates, record.Provider, record.Ms = len(candidates), provider, ms
	if err != nil {
		record.Stage, record.Error = "failed", strutil.Clip(err.Error(), 300)
	} else {
		record.Stage = "done"
		for _, item := range items {
			record.Picks = append(record.Picks, askPick{Key: item.Key, Why: item.Why})
		}
	}
	if saveErr := writeAskRecord(record); saveErr != nil {
		hostlog.Logf("session_search_ask", "outcome=save_failed error=%q", saveErr.Error())
	}
	outcome := "done"
	if err != nil {
		outcome = "failed"
	}
	hostlog.Logf("session_search_ask", "outcome=%s q_chars=%d candidates=%d matches=%d provider=%s ms=%d error=%q",
		outcome, len([]rune(query)), len(candidates), len(items), provider, ms, hostlog.ErrText(err))
}

// buildSessionAskInput: the question, then one numbered block per
// conversation, newest first. Only metadata the search already shows.
func buildSessionAskInput(query string, candidates []catalogCandidate, aliases map[string][]string, now time.Time) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Query: %s\nToday: %s\n", query, now.Format("2006-01-02"))
	roots := make([]string, 0, len(aliases))
	for root := range aliases {
		roots = append(roots, root)
	}
	sort.Strings(roots)
	if len(roots) > 0 {
		b.WriteString("\nRepository aliases (repository: other names):\n")
		for _, root := range roots {
			fmt.Fprintf(&b, "- %s: %s\n", filepath.Base(root), strings.Join(aliases[root], ", "))
		}
	}
	b.WriteString("\nConversations (newest first):\n")
	oneLine := func(s string, n int) string {
		return strutil.Clip(strings.Join(strings.Fields(s), " "), n)
	}
	for i, c := range candidates {
		e := c.Entry
		fmt.Fprintf(&b, "[%d] %s | %s | %s | %s\n", i+1,
			time.UnixMilli(e.At).Format("2006-01-02"), e.RepoLabel,
			filepath.Base(e.Worktree), oneLine(e.Title, 80))
		tasks := e.Tasks
		if len(tasks) > 8 {
			tasks = tasks[len(tasks)-8:]
		}
		if len(tasks) > 0 {
			texts := make([]string, 0, len(tasks))
			for _, t := range tasks {
				texts = append(texts, oneLine(t.Text, 60))
			}
			fmt.Fprintf(&b, "    tasks: %s\n", strings.Join(texts, " / "))
		}
		if e.Prompt != "" && (len(e.Tasks) == 0 || e.Prompt != e.Tasks[len(e.Tasks)-1].Text) {
			fmt.Fprintf(&b, "    asked: %s\n", oneLine(e.Prompt, 100))
		}
	}
	return b.String()
}

func parseSessionAskOutput(raw string, candidates []catalogCandidate) ([]askMatch, error) {
	var out struct {
		Matches []struct {
			N   int    `json:"n"`
			Why string `json:"why"`
		} `json:"matches"`
	}
	if err := json.Unmarshal([]byte(extractJSONObject(raw)), &out); err != nil {
		return nil, fmt.Errorf("the agent's answer was not JSON: %w", err)
	}
	items := make([]askMatch, 0, len(out.Matches))
	seen := map[int]bool{}
	for _, m := range out.Matches {
		// numbers it made up, or repeated, are dropped
		if m.N < 1 || m.N > len(candidates) || seen[m.N] {
			continue
		}
		seen[m.N] = true
		items = append(items, askMatch{
			catalogSearchItem: candidates[m.N-1].Item,
			Why:               strutil.Clip(strings.Join(strings.Fields(m.Why), " "), 120),
		})
		if len(items) == askMaxMatches {
			break
		}
	}
	return items, nil
}

// groupAskBySession: one row per WezDeck session, in the agent's order.
func groupAskBySession(items []askMatch, live map[string]attention.Entry) []askMatch {
	plain := make([]catalogSearchItem, 0, len(items))
	why := map[string]string{}
	for _, item := range items {
		plain = append(plain, item.catalogSearchItem)
		why[item.Key] = item.Why
	}
	liveIDs := make(map[string]bool, len(live))
	for id := range live {
		liveIDs[id] = true
	}
	grouped := groupSearchBySession(plain, currentSessionStore(), liveIDs)
	out := make([]askMatch, 0, len(grouped))
	for _, item := range grouped {
		out = append(out, askMatch{catalogSearchItem: item, Why: why[item.Key]})
	}
	return out
}

func runSessionAskCLI(ctx context.Context, input string) (string, string, error) {
	script := filepath.Join(wezrepo.Root(), "scripts", "runtime", "session-search-ask.sh")
	// the test stack's stand-in (no model call)
	if fake := os.Getenv("WEZDECK_SESSION_ASK_CMD"); fake != "" {
		script = fake
	}
	if _, err := os.Stat(script); err != nil {
		return "", "", fmt.Errorf("session-search-ask script missing: %w", err)
	}
	// claude first (a light model, the script's default), then the other
	// providers the auto-title settings enable
	order := []string{"claude"}
	for _, p := range enabledAutoTitleOrder() {
		if p != "claude" {
			order = append(order, p)
		}
	}
	cmd := exec.CommandContext(ctx, "bash", script, "--order", strings.Join(order, ","))
	cmd.Stdin = strings.NewReader(input)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	provider := ""
	for _, line := range strings.Split(stderr.String(), "\n") {
		if p, ok := strings.CutPrefix(strings.TrimSpace(line), "provider="); ok && p != "" {
			provider = p
		}
	}
	if ctx.Err() == context.DeadlineExceeded {
		return "", provider, errors.New("the agent took longer than two minutes")
	}
	if err != nil {
		return "", provider, fmt.Errorf("%w: %s", err, strutil.Clip(stderr.String(), 180))
	}
	return stdout.String(), provider, nil
}
