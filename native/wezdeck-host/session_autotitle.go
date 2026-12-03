package main

// Background session auto-titler for `wezdeck-host relay`.
//
// Why: Claude / Codex / Grok name a session once at the start and Agy only
// clips its first user message, so long sessions that move on to a new task
// keep a stale title in the web session list. This worker periodically scans
// active sessions (liveSessions), extracts the latest substantive user turns
// plus the newest assistant summary, and asks a host CLI via
// `scripts/runtime/session-autotitle.sh` (which routes through
// adversarial-review/lib/provider.sh) whether the title should update.
//
// Precedence: manual `/rename` (Claude custom-title or locked web rename) >
// auto-title (`~/.local/state/wezdeck/session-titles.json`) > agent native
// title (`readSessionTitle`). Never mutates any agent's transcript files.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

const (
	autoTitleDefaultInterval  = 20 * time.Second
	autoTitleMinCooldown      = 90 * time.Second
	autoTitleTopicShiftAge    = 4 * time.Minute
	autoTitleExecTimeout      = 45 * time.Second
	autoTitleMaxPerSweep      = 2
	autoTitleMaxRunes         = 40
	autoTitlePruneAfter       = 30 * 24 * time.Hour
	autoTitleMaxHistory       = 50
	autoTitleSimilarityThresh = 0.65
	autoTitleRefineWindow     = 3 * time.Minute
)

type autoTitleAction int

const (
	autoTitleShift autoTitleAction = iota
	autoTitleRefine
	autoTitleUnchanged
)

type autoTitleHistoryItem struct {
	Title     string `json:"title"`
	At        int64  `json:"at"`                   // unix ms when this task title became active
	EndedAt   int64  `json:"ended_at,omitempty"`   // unix ms when superseded by a newer task
	UserTurns int    `json:"user_turns,omitempty"` // substantive user turns at the time
	Source    string `json:"source,omitempty"`     // "auto" | "manual" | "native"
	Provider  string `json:"provider,omitempty"`
	// Steps: sub-tasks worked on under this goal (session_autotitle_steps.go).
	Steps []autoTitleStep `json:"steps,omitempty"`
}

type autoTitleEntry struct {
	Title      string `json:"title"`
	Agent      string `json:"agent,omitempty"`
	UpdatedAt  int64  `json:"updated_at"` // unix ms
	UserTurns  int    `json:"user_turns"` // substantive user turns seen when generated
	LastDigest string `json:"last_digest,omitempty"`
	Locked     bool   `json:"locked,omitempty"` // explicit manual /rename
	// Released: the Claude custom title the user handed back to auto-titling
	// (会话信息 › 恢复自动标题). The transcript keeps re-appending it, so while it
	// is still the newest custom title it no longer counts as manual.
	Released string `json:"released,omitempty"`
	// Pending: a topic shift proposed once; applied only when the next
	// evaluation proposes a shift again (one-off sub-steps do not rename).
	Pending string `json:"pending,omitempty"`
	// Subtitle: the current step under the goal title (二级标题); SubtitleAt
	// is when it was named. Kept across evaluations that answer UNCHANGED.
	Subtitle   string                 `json:"subtitle,omitempty"`
	SubtitleAt int64                  `json:"subtitle_at,omitempty"`
	Provider   string                 `json:"provider,omitempty"`
	History    []autoTitleHistoryItem `json:"history,omitempty"`
}

type autoTitleFile struct {
	Version int                       `json:"version"`
	Entries map[string]autoTitleEntry `json:"entries"`
}

var autoTitleCache struct {
	mu      sync.Mutex
	path    string
	info    os.FileInfo
	entries map[string]autoTitleEntry
}

func autoTitleStorePath() string {
	if p := strings.TrimSpace(os.Getenv("WEZDECK_SESSION_TITLES_FILE")); p != "" {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".local", "state", "wezdeck", "session-titles.json")
}

func loadAutoTitles() map[string]autoTitleEntry {
	path := autoTitleStorePath()
	if path == "" {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil
	}
	autoTitleCache.mu.Lock()
	defer autoTitleCache.mu.Unlock()
	if autoTitleCache.path == path && autoTitleCache.info != nil &&
		os.SameFile(autoTitleCache.info, info) &&
		autoTitleCache.info.ModTime().Equal(info.ModTime()) &&
		autoTitleCache.info.Size() == info.Size() {
		return cloneAutoTitles(autoTitleCache.entries)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var doc autoTitleFile
	if json.Unmarshal(data, &doc) != nil || doc.Entries == nil {
		return nil
	}
	autoTitleCache.path = path
	autoTitleCache.info = info
	autoTitleCache.entries = doc.Entries
	return cloneAutoTitles(doc.Entries)
}

func cloneAutoTitleHistory(in []autoTitleHistoryItem) []autoTitleHistoryItem {
	if len(in) == 0 {
		return nil
	}
	out := make([]autoTitleHistoryItem, len(in))
	copy(out, in)
	return out
}

func cloneAutoTitles(in map[string]autoTitleEntry) map[string]autoTitleEntry {
	out := make(map[string]autoTitleEntry, len(in))
	for k, v := range in {
		v.History = cloneAutoTitleHistory(v.History)
		out[k] = v
	}
	return out
}

func normalizeTitleForCompare(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		switch r {
		case ' ', '\t', '\n', '\r', '-', '_', '/', '·', '•', '、', '，', ',', '。', '.', ':', '：', ';', '；', '(', ')', '（', '）', '[', ']', '【', '】', '「', '」', '"', '\'':
			continue
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// titleSimilarity returns bigram Jaccard similarity in [0, 1] over normalized runes.
// Works uniformly for CJK and Latin titles to keep minor rewordings from creating
// noisy duplicate task entries in the session's title history.
func titleSimilarity(a, b string) float64 {
	na := normalizeTitleForCompare(a)
	nb := normalizeTitleForCompare(b)
	if na == "" || nb == "" {
		return 0
	}
	if na == nb {
		return 1
	}
	ra := []rune(na)
	rb := []rune(nb)
	if len(ra) < 2 || len(rb) < 2 {
		return 0
	}
	grams := func(rs []rune) map[string]struct{} {
		m := make(map[string]struct{}, len(rs)-1)
		for i := 0; i < len(rs)-1; i++ {
			m[string(rs[i:i+2])] = struct{}{}
		}
		return m
	}
	ga := grams(ra)
	gb := grams(rb)
	inter := 0
	for g := range ga {
		if _, ok := gb[g]; ok {
			inter++
		}
	}
	union := len(ga) + len(gb) - inter
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

func seedHistoryFromEntry(e autoTitleEntry) []autoTitleHistoryItem {
	if len(e.History) > 0 {
		return cloneAutoTitleHistory(e.History)
	}
	if strings.TrimSpace(e.Title) == "" {
		return nil
	}
	src := "auto"
	if e.Locked {
		src = "manual"
	}
	return []autoTitleHistoryItem{{
		Title:     e.Title,
		At:        e.UpdatedAt,
		UserTurns: e.UserTurns,
		Source:    src,
		Provider:  e.Provider,
	}}
}

func appendTitleHistory(prev []autoTitleHistoryItem, next autoTitleHistoryItem, action autoTitleAction) []autoTitleHistoryItem {
	next.Title = strings.TrimSpace(next.Title)
	out := cloneAutoTitleHistory(prev)
	if next.Title == "" {
		return out
	}
	if len(out) == 0 {
		next.EndedAt = 0
		return []autoTitleHistoryItem{next}
	}
	last := &out[len(out)-1]
	if normalizeTitleForCompare(last.Title) == normalizeTitleForCompare(next.Title) {
		if next.Provider != "" && last.Provider == "" {
			last.Provider = next.Provider
		}
		if next.UserTurns > last.UserTurns {
			last.UserTurns = next.UserTurns
		}
		return out
	}
	isRefine := action == autoTitleRefine
	if !isRefine && next.Source == "auto" && last.Source == "auto" {
		if titleSimilarity(last.Title, next.Title) >= autoTitleSimilarityThresh {
			isRefine = true
		} else if last.At > 0 && next.At > last.At &&
			next.At-last.At < autoTitleRefineWindow.Milliseconds() &&
			last.UserTurns > 0 && next.UserTurns > 0 &&
			next.UserTurns-last.UserTurns <= 1 {
			isRefine = true
		}
	}
	if isRefine {
		last.Title = next.Title
		if next.Provider != "" {
			last.Provider = next.Provider
		}
		if next.UserTurns > last.UserTurns {
			last.UserTurns = next.UserTurns
		}
		return out
	}
	if next.At > last.At {
		last.EndedAt = next.At
	}
	next.EndedAt = 0
	out = append(out, next)
	if len(out) > autoTitleMaxHistory {
		out = out[len(out)-autoTitleMaxHistory:]
	}
	return out
}

func saveAutoTitleEntry(sessionID string, entry autoTitleEntry) error {
	return saveAutoTitleEntryWithAction(sessionID, entry, autoTitleShift)
}

func saveAutoTitleEntryWithAction(sessionID string, entry autoTitleEntry, action autoTitleAction) error {
	path := autoTitleStorePath()
	if path == "" || sessionID == "" {
		return nil
	}
	autoTitleCache.mu.Lock()
	defer autoTitleCache.mu.Unlock()

	entries := map[string]autoTitleEntry{}
	if data, err := os.ReadFile(path); err == nil {
		var doc autoTitleFile
		if json.Unmarshal(data, &doc) == nil && doc.Entries != nil {
			entries = doc.Entries
		}
	}
	existing, hasExisting := entries[sessionID]
	// Do not clobber a manual lock with an automatic update.
	if hasExisting && existing.Locked && !entry.Locked {
		return nil
	}
	// An automatic update keeps the released manual name; a new manual
	// rename (Locked) starts over.
	if !entry.Locked && entry.Released == "" {
		entry.Released = existing.Released
	}
	if normalizeTitleForCompare(entry.Subtitle) == normalizeTitleForCompare(entry.Title) {
		entry.Subtitle, entry.SubtitleAt = "", 0
	}
	// A save without a new step keeps the current one, unless the goal moved
	// on (the old step belongs to the previous title) or a manual rename.
	newStep := entry.Subtitle != "" &&
		normalizeTitleForCompare(entry.Subtitle) != normalizeTitleForCompare(existing.Subtitle)
	sameGoal := normalizeTitleForCompare(entry.Title) == normalizeTitleForCompare(existing.Title) ||
		action != autoTitleShift
	if entry.Subtitle == "" && !entry.Locked && sameGoal {
		entry.Subtitle, entry.SubtitleAt = existing.Subtitle, existing.SubtitleAt
	}
	history := seedHistoryFromEntry(existing)
	if action == autoTitleUnchanged {
		if len(history) == 0 && strings.TrimSpace(entry.Title) != "" {
			src := "auto"
			if entry.Locked {
				src = "manual"
			}
			history = []autoTitleHistoryItem{{
				Title:     strings.TrimSpace(entry.Title),
				At:        entry.UpdatedAt,
				UserTurns: entry.UserTurns,
				Source:    src,
				Provider:  entry.Provider,
			}}
		}
	} else if strings.TrimSpace(entry.Title) != "" {
		src := "auto"
		if entry.Locked {
			src = "manual"
		}
		history = appendTitleHistory(history, autoTitleHistoryItem{
			Title:     strings.TrimSpace(entry.Title),
			At:        entry.UpdatedAt,
			UserTurns: entry.UserTurns,
			Source:    src,
			Provider:  entry.Provider,
		}, action)
	}
	if newStep && !entry.Locked {
		if entry.SubtitleAt == 0 {
			entry.SubtitleAt = entry.UpdatedAt
		}
		history = appendTitleStep(history, autoTitleStep{
			Title: entry.Subtitle, At: entry.SubtitleAt, UserTurns: entry.UserTurns,
		})
	}
	entry.History = history
	entries[sessionID] = entry

	cutoff := time.Now().Add(-autoTitlePruneAfter).UnixMilli()
	for id, e := range entries {
		if id != sessionID && !e.Locked && e.Released == "" && e.UpdatedAt > 0 && e.UpdatedAt < cutoff {
			delete(entries, id)
		}
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	body, err := json.MarshalIndent(autoTitleFile{Version: 1, Entries: entries}, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".session-titles-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(append(body, '\n')); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	_ = tmp.Chmod(0o600)
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if info, err := os.Stat(path); err == nil {
		autoTitleCache.path = path
		autoTitleCache.info = info
		autoTitleCache.entries = cloneAutoTitles(entries)
	}
	return nil
}

// lockSessionTitle records an explicit /rename from the web console so it takes
// effect immediately across all agents and prevents background auto-titling
// from overwriting the user's chosen title.
func lockSessionTitle(sessionID, agent, title string) {
	title = strings.TrimSpace(title)
	if sessionID == "" || title == "" {
		return
	}
	_ = saveAutoTitleEntry(sessionID, autoTitleEntry{
		Title:     strutil.Clip(title, autoTitleMaxRunes),
		Agent:     agent,
		UpdatedAt: time.Now().UnixMilli(),
		Locked:    true,
	})
}

// manualSessionTitle: the session's manual name — Claude's custom title (a
// /rename, or one inherited across /clear) unless the user released it, else a
// locked web rename. "" when the title is left to auto-titling.
func manualSessionTitle(sessionID, path, agent string) string {
	var rec autoTitleEntry
	if sessionID != "" {
		if entries := loadAutoTitles(); entries != nil {
			rec = entries[sessionID]
		}
	}
	if agent == "claude" && path != "" {
		if custom := claudeCustomTitle(path); custom != "" &&
			normalizeTitleForCompare(custom) != normalizeTitleForCompare(rec.Released) {
			return custom
		}
	}
	if rec.Locked && strings.TrimSpace(rec.Title) != "" {
		return rec.Title
	}
	return ""
}

// resolveSessionTitle applies the unified title precedence:
// 1. Claude manual `/rename` (non-inherited custom-title)
// 2. Locked manual rename in session-titles.json (web `/rename` for any agent)
// 3. Background auto-generated title in session-titles.json
// 4. Agent native title (Claude ai-title, Grok summary, Codex index, Agy first turn)
func resolveSessionTitle(sessionID, path, agent string) string {
	if manual := manualSessionTitle(sessionID, path, agent); manual != "" {
		return manual
	}
	if sessionID != "" {
		if entries := loadAutoTitles(); entries != nil {
			if rec, ok := entries[sessionID]; ok && rec.Title != "" {
				return rec.Title
			}
		}
	}
	if agent == "claude" {
		// a released custom title must not come back through the native read
		return claudeAITitle(path)
	}
	return readSessionTitle(path, agent)
}

func shouldAutoTitle(e attention.Entry, prev autoTitleEntry, hasPrev bool, ctx autoTitleContext, now time.Time) (string, bool) {
	if ctx.substantiveUsers == 0 || ctx.digest == "" {
		return "", false
	}
	if hasPrev && prev.Locked {
		return "", false
	}
	if hasPrev && prev.LastDigest == ctx.digest {
		return "", false
	}
	if !hasPrev || prev.Title == "" {
		return "first_turn", true
	}
	// Existing auto-title: wait until the turn settles so we see the full reply
	// and never compete with an active turn.
	if e.Status == "running" {
		return "", false
	}
	age := now.Sub(time.UnixMilli(prev.UpdatedAt))
	if age < autoTitleMinCooldown {
		return "", false
	}
	if ctx.substantiveUsers >= prev.UserTurns+2 {
		return "topic_shift", true
	}
	if ctx.substantiveUsers > prev.UserTurns && age >= autoTitleTopicShiftAge {
		return "topic_shift", true
	}
	return "", false
}

// resolveSessionTitleHistory returns the chronological list of task titles
// recorded for a session (oldest to newest).
func resolveSessionTitleHistory(sessionID, path, agent string) []autoTitleHistoryItem {
	var hist []autoTitleHistoryItem
	if sessionID != "" {
		if entries := loadAutoTitles(); entries != nil {
			if rec, ok := entries[sessionID]; ok {
				hist = seedHistoryFromEntry(rec)
			}
		}
	}
	if agent == "claude" && path != "" {
		if manual := manualSessionTitle(sessionID, path, agent); manual != "" {
			if len(hist) == 0 || normalizeTitleForCompare(hist[len(hist)-1].Title) != normalizeTitleForCompare(manual) {
				hist = appendTitleHistory(hist, autoTitleHistoryItem{
					Title:  manual,
					At:     lastTurnAt(path, agent),
					Source: "manual",
				}, autoTitleShift)
			}
		}
	}
	return hist
}

// parseAutoTitleOutput cleans raw single-shot CLI output into a safe title and
// history update action (shift / refine / unchanged).
func parseAutoTitleOutput(raw string) (string, autoTitleAction, bool) {
	line := ""
	for _, l := range strings.Split(raw, "\n") {
		s := strings.TrimSpace(l)
		if s == "" || strings.HasPrefix(s, "```") {
			continue
		}
		if _, isStep := cutStepPrefix(s); isStep {
			continue
		}
		line = s
		break
	}
	if line == "" {
		return "", autoTitleShift, false
	}
	action := autoTitleShift
	for _, p := range []string{"REFINE:", "REFINE：", "refine:", "refine："} {
		if strings.HasPrefix(line, p) {
			action = autoTitleRefine
			line = strings.TrimSpace(strings.TrimPrefix(line, p))
			break
		}
	}
	if action == autoTitleShift {
		for _, p := range []string{"SHIFT:", "SHIFT：", "shift:", "shift："} {
			if strings.HasPrefix(line, p) {
				line = strings.TrimSpace(strings.TrimPrefix(line, p))
				break
			}
		}
	}
	line = cleanAutoTitleLine(line)
	if line == "" {
		return "", autoTitleShift, false
	}
	upper := strings.ToUpper(line)
	if upper == "UNCHANGED" || strings.HasPrefix(upper, "UNCHANGED ") || strings.HasPrefix(upper, "UNCHANGED(") ||
		upper == "KEEP" || strings.HasPrefix(upper, "KEEP ") || strings.HasPrefix(upper, "KEEP(") {
		return "", autoTitleUnchanged, true
	}
	if strings.Contains(line, "__PROVIDER_UNAVAILABLE__") ||
		strings.HasPrefix(strings.ToLower(line), "error:") ||
		strings.HasPrefix(line, "我先") ||
		strings.HasPrefix(line, "我将") ||
		strings.Contains(line, "计划文件") {
		return "", autoTitleShift, false
	}
	runes := []rune(line)
	if len(runes) < 2 {
		return "", autoTitleShift, false
	}
	if len(runes) > autoTitleMaxRunes {
		line = strings.TrimSpace(string(runes[:autoTitleMaxRunes]))
	}
	return line, action, true
}

// runAutoTitleFunc is injectable for tests; production routes through
// scripts/runtime/session-autotitle.sh → adversarial-review/lib/provider.sh.
var runAutoTitleFunc = runAutoTitleCLI

// cleanAutoTitleLine strips bullet / prefix / quote wrappers and a trailing
// period from one line of title CLI output.
func cleanAutoTitleLine(line string) string {
	for _, prefix := range []string{"标题：", "标题:", "Title:", "title:", "- ", "* "} {
		if strings.HasPrefix(line, prefix) {
			line = strings.TrimSpace(strings.TrimPrefix(line, prefix))
		}
	}
	line = strings.Trim(line, "\"'`“”‘’《》【】「」")
	line = strings.TrimRight(line, "。.;；")
	line = strings.Trim(line, "\"'`“”‘’《》【】「」")
	return strings.TrimSpace(line)
}

func runAutoTitleCLI(ctx context.Context, promptInput string) (output string, provider string, err error) {
	script := filepath.Join(wezrepo.Root(), "scripts", "runtime", "session-autotitle.sh")
	if _, statErr := os.Stat(script); statErr != nil {
		return "", "", fmt.Errorf("autotitle script missing: %w", statErr)
	}
	args := []string{script}
	if cfg := loadAutoTitleConfig(); cfg.Provider != "" {
		args = append(args, "--provider", cfg.Provider)
	} else if order := enabledAutoTitleOrder(); len(order) > 0 {
		args = append(args, "--order", strings.Join(order, ","))
	} else {
		return "", "", fmt.Errorf("no enabled auto-title CLI provider available")
	}
	cmd := exec.CommandContext(ctx, "bash", args...)
	cmd.Stdin = strings.NewReader(promptInput)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err = cmd.Run()
	for _, line := range strings.Split(stderr.String(), "\n") {
		if p, ok := strings.CutPrefix(strings.TrimSpace(line), "provider="); ok && p != "" {
			provider = p
		}
	}
	if err != nil {
		return "", provider, fmt.Errorf("%w: %s", err, strutil.Clip(stderr.String(), 180))
	}
	return stdout.String(), provider, nil
}

type autoTitleBackoff struct {
	fails     int
	nextAfter time.Time
}

type autoTitler struct {
	mu      sync.Mutex
	backoff map[string]autoTitleBackoff
	now     func() time.Time
}

func newAutoTitler() *autoTitler {
	return &autoTitler{
		backoff: map[string]autoTitleBackoff{},
		now:     time.Now,
	}
}

func (a *autoTitler) recordFailure(sessionID string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	b := a.backoff[sessionID]
	b.fails++
	delay := 2 * time.Minute
	if b.fails == 2 {
		delay = 5 * time.Minute
	} else if b.fails >= 3 {
		delay = 15 * time.Minute
	}
	b.nextAfter = a.now().Add(delay)
	a.backoff[sessionID] = b
}

func (a *autoTitler) clearFailure(sessionID string) {
	a.mu.Lock()
	delete(a.backoff, sessionID)
	a.mu.Unlock()
}

func (a *autoTitler) coolingDown(sessionID string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	b, ok := a.backoff[sessionID]
	return ok && a.now().Before(b.nextAfter)
}

type autoTitleCandidate struct {
	id           string
	entry        attention.Entry
	path         string
	agent        string
	currentTitle string
	prev         autoTitleEntry
	hasPrev      bool
	ctx          autoTitleContext
	trigger      string
}

func (a *autoTitler) sweep(ctx context.Context, entries map[string]attention.Entry) int {
	saved := loadAutoTitles()
	now := a.now()
	var cands []autoTitleCandidate

	for id, e := range entries {
		if id == "" || a.coolingDown(id) {
			continue
		}
		path, agent := findTranscript(id)
		if path == "" || agent == "" {
			continue
		}
		// Never override a manual name (Claude /rename, inherited or web lock).
		if manualSessionTitle(id, path, agent) != "" {
			continue
		}
		prev, hasPrev := saved[id]
		currentTitle := prev.Title
		if currentTitle == "" && agent != "claude" {
			currentTitle = readSessionTitle(path, agent)
		}
		tctx := buildAutoTitleContext(e, path, agent, currentTitle, prev.History)
		trigger, ok := shouldAutoTitle(e, prev, hasPrev, tctx, now)
		if !ok {
			continue
		}
		cands = append(cands, autoTitleCandidate{
			id: id, entry: e, path: path, agent: agent,
			currentTitle: currentTitle, prev: prev, hasPrev: hasPrev,
			ctx: tctx, trigger: trigger,
		})
	}

	// Prioritize newest sessions first; cap per sweep so restarts never burst.
	sort.Slice(cands, func(i, j int) bool {
		return cands[i].entry.TS > cands[j].entry.TS
	})
	if len(cands) > autoTitleMaxPerSweep {
		cands = cands[:autoTitleMaxPerSweep]
	}

	processed := 0
	for _, c := range cands {
		if ctx.Err() != nil {
			break
		}
		a.runCandidate(ctx, c)
		processed++
	}
	return processed
}

func (a *autoTitler) runCandidate(parent context.Context, c autoTitleCandidate) {
	started := a.now()
	runCtx, cancel := context.WithTimeout(parent, autoTitleExecTimeout)
	defer cancel()

	raw, provider, err := runAutoTitleFunc(runCtx, c.ctx.promptText)
	elapsed := a.now().Sub(started).Milliseconds()
	if err != nil {
		a.recordFailure(c.id)
		outcome := "error"
		if runCtx.Err() == context.DeadlineExceeded {
			outcome = "timeout"
		}
		hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=%s outcome=%s latency_ms=%d",
			c.id, c.agent, provider, c.trigger, outcome, elapsed)
		return
	}

	title, action, valid := parseAutoTitleOutput(raw)
	step := parseAutoTitleStep(raw)
	stepAt := int64(0)
	if step != "" {
		stepAt = a.now().UnixMilli()
	}
	if !valid {
		a.recordFailure(c.id)
		hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=%s outcome=invalid latency_ms=%d",
			c.id, c.agent, provider, c.trigger, elapsed)
		return
	}
	a.clearFailure(c.id)

	if action == autoTitleUnchanged {
		kept := c.prev.Title
		if kept == "" {
			kept = c.currentTitle
		}
		_ = saveAutoTitleEntryWithAction(c.id, autoTitleEntry{
			Title:      kept,
			Agent:      c.agent,
			UpdatedAt:  a.now().UnixMilli(),
			UserTurns:  c.ctx.substantiveUsers,
			LastDigest: c.ctx.digest,
			Provider:   provider,
			Subtitle:   step,
			SubtitleAt: stepAt,
		}, autoTitleUnchanged)
		hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=%s outcome=unchanged step=%t latency_ms=%d",
			c.id, c.agent, provider, c.trigger, step != "", elapsed)
		return
	}

	// Hysteresis: a topic shift away from an existing title must be proposed
	// by two evaluations in a row; one sub-step (verify, ship, a reply to a
	// colleague) no longer renames a long session. First titles and a manual
	// refresh apply at once.
	if action == autoTitleShift && c.trigger == "topic_shift" && c.prev.Title != "" && c.prev.Pending == "" {
		_ = saveAutoTitleEntryWithAction(c.id, autoTitleEntry{
			Title:      c.prev.Title,
			Agent:      c.agent,
			UpdatedAt:  c.prev.UpdatedAt,
			UserTurns:  c.ctx.substantiveUsers,
			LastDigest: c.ctx.digest,
			Provider:   c.prev.Provider,
			Pending:    title,
			Subtitle:   step,
			SubtitleAt: stepAt,
		}, autoTitleUnchanged)
		hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=%s outcome=pending len=%d latency_ms=%d",
			c.id, c.agent, provider, c.trigger, len([]rune(title)), elapsed)
		return
	}

	_ = saveAutoTitleEntryWithAction(c.id, autoTitleEntry{
		Title:      title,
		Agent:      c.agent,
		UpdatedAt:  a.now().UnixMilli(),
		UserTurns:  c.ctx.substantiveUsers,
		LastDigest: c.ctx.digest,
		Provider:   provider,
		Subtitle:   step,
		SubtitleAt: stepAt,
	}, action)
	outcome := "updated"
	if action == autoTitleRefine {
		outcome = "refined"
	}
	hostlog.Logf("session_title_auto", "session_id=%s agent=%s provider=%s trigger=%s outcome=%s len=%d step=%t latency_ms=%d",
		c.id, c.agent, provider, c.trigger, outcome, len([]rune(title)), step != "", elapsed)
}

func autoTitleInterval() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("WEZDECK_AUTOTITLE_INTERVAL_S")); raw != "" {
		if secs, err := strconv.Atoi(raw); err == nil && secs >= 5 {
			return time.Duration(secs) * time.Second
		}
	}
	return autoTitleDefaultInterval
}

func startAutoTitler(ctx context.Context) {
	titler := newAutoTitler()
	setActiveTitler(titler)
	cfg := loadAutoTitleConfig()
	hostlog.Logf("session_title_auto", "outcome=started enabled=%t provider=%q interval_s=%d",
		cfg.Enabled, cfg.Provider, cfg.IntervalS)

	// Initial short delay so relay startup / websocket connect finishes first.
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			cfg = loadAutoTitleConfig()
			if cfg.Enabled {
				if entries, err := liveSessions(); err == nil && len(entries) > 0 {
					titler.sweep(ctx, entries)
				}
			}
			next := time.Duration(cfg.IntervalS) * time.Second
			if next < 10*time.Second {
				next = autoTitleDefaultInterval
			}
			timer.Reset(next)
		}
	}
}
