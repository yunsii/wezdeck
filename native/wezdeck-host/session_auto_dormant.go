package main

// Auto dormancy under resource pressure (docs/remote-sessions.md). On
// 2026-12-12 idle agent panes held 120 of 128 inotify instances and a new
// `next dev` could not start. The relay grades host pressure (inotify,
// oom-guard memory level, memory PSI, CPU load) into ok / tight / critical;
// under pressure it puts idle live agents to sleep — the same dormant shell
// cold restore leaves (@wezdeck_dormant=1, conversation pinned, resumed when
// a message is sent) — best payoff first, re-measuring after each one and
// stopping as soon as the tier drops. Tight only touches sessions idle for
// hours, critical also recent ones. No timer-based dormancy: an idle
// session that costs nothing while the host is fine stays up.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/proc"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

const (
	autoDormantEvery = time.Minute
	// inotify is re-measured after each dormancy, so one tick can free
	// several; this only bounds a tick if the count does not move
	autoDormantMaxPerTick = 8
	autoDormantRecentKeep = 20
)

// Pressure tiers, ordered.
const (
	tierOK       = 0
	tierTight    = 1
	tierCritical = 2
)

var tierNames = [...]string{"ok", "tight", "critical"}

// autoDormantConfig: thresholds, each overridable by an environment
// variable (WEZDECK_AUTO_DORMANT_*, read per tick) and listed in
// docs/remote-sessions.md.
type autoDormantConfig struct {
	InotifyTightPct float64 `json:"inotify_tight_pct"` // 80: the banner's warn line
	InotifyCritPct  float64 `json:"inotify_crit_pct"`  // 95: the banner's crit line
	PSITight        float64 `json:"psi_tight"`         // memory PSI some avg10, %
	PSICrit         float64 `json:"psi_crit"`
	TightIdleMin    int64   `json:"tight_idle_min"`    // tight: idle ≥ 2 h
	CriticalIdleMin int64   `json:"critical_idle_min"` // critical: idle ≥ 10 min
}

func envFloat(name string, def float64) float64 {
	if v, err := strconv.ParseFloat(os.Getenv(name), 64); err == nil && v > 0 {
		return v
	}
	return def
}

func envMinutes(name string, def int64) int64 {
	if v, err := strconv.ParseInt(os.Getenv(name), 10, 64); err == nil && v > 0 {
		return v
	}
	return def
}

func readAutoDormantConfig() autoDormantConfig {
	return autoDormantConfig{
		InotifyTightPct: envFloat("WEZDECK_AUTO_DORMANT_INOTIFY_TIGHT_PCT", inotifyWarnPct),
		InotifyCritPct:  envFloat("WEZDECK_AUTO_DORMANT_INOTIFY_CRIT_PCT", inotifyCritPct),
		PSITight:        envFloat("WEZDECK_AUTO_DORMANT_PSI_TIGHT", 10),
		PSICrit:         envFloat("WEZDECK_AUTO_DORMANT_PSI_CRIT", 40),
		TightIdleMin:    envMinutes("WEZDECK_AUTO_DORMANT_TIGHT_IDLE_MIN", 120),
		CriticalIdleMin: envMinutes("WEZDECK_AUTO_DORMANT_CRITICAL_IDLE_MIN", 10),
	}
}

func (c autoDormantConfig) minIdle(tier int) time.Duration {
	if tier >= tierCritical {
		return time.Duration(c.CriticalIdleMin) * time.Minute
	}
	return time.Duration(c.TightIdleMin) * time.Minute
}

type autoDormantEvent struct {
	ID      string  `json:"id"`
	Title   string  `json:"title,omitempty"`
	Agent   string  `json:"agent,omitempty"`
	Tier    string  `json:"tier"`
	Reasons string  `json:"reasons"` // e.g. "inotify 120/128, memory warn 87%"
	IdleMin int64   `json:"idle_min"`
	Score   float64 `json:"score"`
	Inotify int     `json:"inotify"`
	RSSMiB  int64   `json:"rss_mib"`
	At      int64   `json:"at"`
}

// autoDormantStatus: host.resources `auto_dormant`.
type autoDormantStatus struct {
	Enabled bool               `json:"enabled"`
	Tier    string             `json:"tier"`
	Reasons string             `json:"reasons,omitempty"`
	Config  autoDormantConfig  `json:"config"`
	Recent  []autoDormantEvent `json:"recent"`
}

var autoDormant = struct {
	sync.Mutex
	recent  []autoDormantEvent
	starved bool // logged pressure without candidates this episode
}{}

func autoDormantEnabled() bool { return os.Getenv("WEZDECK_AUTO_DORMANT") != "0" }

// readAutoDormantStatus: the current tier from the same sample the
// resource page shows, the thresholds, and the last sleeps.
func readAutoDormantStatus(res hostResourceStatus, now time.Time) autoDormantStatus {
	cfg := readAutoDormantConfig()
	tier, _, reasons := autoDormantPressure(res, now, cfg)
	autoDormant.Lock()
	defer autoDormant.Unlock()
	return autoDormantStatus{Enabled: autoDormantEnabled(), Tier: tierNames[tier], Reasons: reasons,
		Config: cfg, Recent: append([]autoDormantEvent{}, autoDormant.recent...)}
}

// autoDormantPressure grades the host. inotifyTier is the part inotify
// alone explains: only inotify is re-measured within a tick (oom-guard
// samples memory on its own schedule).
func autoDormantPressure(res hostResourceStatus, now time.Time, cfg autoDormantConfig) (tier, inotifyTier int, reasons string) {
	var why []string
	raise := func(t int, reason string) {
		tier = max(tier, t)
		why = append(why, reason)
	}
	if in := res.Inotify; in.Limit > 0 {
		pct := float64(in.Used) * 100 / float64(in.Limit)
		switch {
		case pct >= cfg.InotifyCritPct:
			inotifyTier = tierCritical
		case pct >= cfg.InotifyTightPct:
			inotifyTier = tierTight
		}
		if inotifyTier > tierOK {
			raise(inotifyTier, fmt.Sprintf("inotify %d/%d", in.Used, in.Limit))
		}
	}
	m := res.Memory
	if m.SampledAt > 0 && now.Sub(time.UnixMilli(m.SampledAt)) < 90*time.Second {
		switch m.Level {
		case "crit":
			raise(tierCritical, fmt.Sprintf("memory crit %.0f%%", m.UsedPct))
		case "warn":
			raise(tierTight, fmt.Sprintf("memory warn %.0f%%", m.UsedPct))
		}
		if m.PSIMemory != nil {
			switch psi := *m.PSIMemory; {
			case psi >= cfg.PSICrit:
				raise(tierCritical, fmt.Sprintf("memory psi %.0f%%", psi))
			case psi >= cfg.PSITight:
				raise(tierTight, fmt.Sprintf("memory psi %.0f%%", psi))
			}
		}
		// an idle agent costs little CPU: load alone never makes it critical
		if m.LoadLevel == "crit" {
			raise(tierTight, fmt.Sprintf("load %.1f", m.Load5))
		}
	}
	return tier, inotifyTier, strings.Join(why, ", ")
}

// autoDormantEligible: the hard protections. Never a session with a tmux
// client attached, one that is working or printing, one with a question to
// answer, a background task, or unsent / deferred messages. Opening a
// session on the Web is not activity.
func autoDormantEligible(c sessionCard, pending func(id string) bool) bool {
	if c.TmuxPane == "" || c.RestartPending || !c.Detached {
		return false
	}
	if c.Status != "idle" && c.Status != "done" {
		return false
	}
	if c.WaitingKind != "" || c.RunningKind != "" || len(c.Background) > 0 {
		return false
	}
	return pending == nil || !pending(c.ID)
}

// sessionIdleFor: time since the last real interaction — the agent's own
// turn or output (attention ts / order), a sent message, a manual resume,
// desk typing. Detail reads do not count.
func sessionIdleFor(c sessionCard, now time.Time) time.Duration {
	last := max(c.OrderAt, c.TS, lastSentAt(c.ID))
	recoveredMu.Lock()
	if at := recoveredAt[c.ID]; !at.IsZero() {
		last = max(last, at.UnixMilli())
	}
	recoveredMu.Unlock()
	idle := time.Duration(1<<62 - 1)
	if last > 0 {
		idle = now.Sub(time.UnixMilli(last))
	}
	if c.DeskIdleS >= 0 {
		idle = min(idle, time.Duration(c.DeskIdleS)*time.Second)
	}
	return max(idle, 0)
}

func lastSentAt(id string) int64 {
	var last int64
	for _, rec := range readOutboxCached().Items {
		if rec.SessionID == id && rec.CreatedAt > last {
			last = rec.CreatedAt
		}
	}
	return last
}

// paneCost: what sleeping the session frees — inotify instances and RSS of
// its pane's process tree.
type paneCost struct {
	Inotify int
	RSSMiB  int64
}

func paneTreeCost(pid int) paneCost {
	var cost paneCost
	proc.Descendants(pid, 256, func(p int) bool {
		dir := filepath.Join("/proc", strconv.Itoa(p))
		if fds, err := os.ReadDir(filepath.Join(dir, "fd")); err == nil {
			for _, fd := range fds {
				if target, err := os.Readlink(filepath.Join(dir, "fd", fd.Name())); err == nil && target == "anon_inode:inotify" {
					cost.Inotify++
				}
			}
		}
		if raw, err := os.ReadFile(filepath.Join(dir, "statm")); err == nil {
			if f := strings.Fields(string(raw)); len(f) > 1 {
				if pages, err := strconv.ParseInt(f[1], 10, 64); err == nil {
					cost.RSSMiB += pages * int64(os.Getpagesize()) >> 20
				}
			}
		}
		return false
	})
	return cost
}

// autoDormantScore: idle hours × what it frees. One inotify instance counts
// like 256 MiB of RSS; the 1 keeps a costless session rankable by idle time.
// A 5-hour-idle agy (7 instances, ~400 MiB) outranks a just-idle claude.
func autoDormantScore(idle time.Duration, cost paneCost) float64 {
	return idle.Hours() * (1 + float64(cost.Inotify) + float64(cost.RSSMiB)/256)
}

type autoDormantDeps struct {
	read  func() hostResourceStatus // fresh inotify sample on each call
	list  func() ([]sessionCard, error)
	probe func(c sessionCard) (paneCost, bool) // live agent, resumable afterwards
	sleep func(c sessionCard, reason string) error
}

type dormantCandidate struct {
	card  sessionCard
	idle  time.Duration
	cost  paneCost
	score float64
}

// autoDormantTick sleeps the best-paying candidates while the tier holds.
// After each one it re-measures and stops once the tier drops; when memory,
// PSI or load (not re-sampled within a tick) set the tier, it stops after
// one and the next tick continues.
func autoDormantTick(now time.Time, d autoDormantDeps) int {
	cfg := readAutoDormantConfig()
	start, inotifyTier, reasons := autoDormantPressure(d.read(), now, cfg)
	if start == tierOK {
		autoDormant.Lock()
		autoDormant.starved = false
		autoDormant.Unlock()
		return 0
	}
	cards, err := d.list()
	if err != nil {
		hostlog.Logf("auto_dormant", "outcome=list_failed tier=%s reasons=%q err=%q", tierNames[start], reasons, err.Error())
		return 0
	}
	minIdle := cfg.minIdle(start)
	var candidates []dormantCandidate
	for _, c := range cards {
		if !autoDormantEligible(c, sessionHasPendingWork) {
			continue
		}
		idle := sessionIdleFor(c, now)
		if idle < minIdle {
			continue
		}
		cost, ok := d.probe(c)
		if !ok || sessionHasLiveMonitor(c.ID) {
			continue
		}
		candidates = append(candidates, dormantCandidate{c, idle, cost, autoDormantScore(idle, cost)})
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].score > candidates[j].score })
	if len(candidates) == 0 {
		autoDormant.Lock()
		first := !autoDormant.starved
		autoDormant.starved = true
		autoDormant.Unlock()
		if first {
			hostlog.Logf("auto_dormant", "outcome=no_candidate tier=%s reasons=%q min_idle_min=%d sessions=%d",
				tierNames[start], reasons, int64(minIdle/time.Minute), len(cards))
		}
		return 0
	}
	tier := start
	slept := 0
	for _, cand := range candidates {
		if slept >= autoDormantMaxPerTick {
			break
		}
		if slept > 0 {
			if inotifyTier < tier {
				break // memory / load set the tier: wait for the next sample
			}
			if tier, inotifyTier, reasons = autoDormantPressure(d.read(), now, cfg); tier < start {
				hostlog.Logf("auto_dormant", "outcome=tier_dropped from=%s to=%s slept=%d", tierNames[start], tierNames[tier], slept)
				break
			}
		}
		c := cand.card
		started := time.Now()
		idleMin := int64(cand.idle / time.Minute)
		reason := tierNames[tier] + ": " + reasons
		if err := d.sleep(c, reason); err != nil {
			hostlog.Logf("auto_dormant", "outcome=failed session=%s agent=%s tier=%s reasons=%q idle_min=%d score=%.1f err=%q",
				c.ID, c.Agent, tierNames[tier], reasons, idleMin, cand.score, err.Error())
			continue
		}
		slept++
		hostlog.Logf("auto_dormant", "outcome=dormant session=%s agent=%s profile=%s tier=%s reasons=%q idle_min=%d score=%.1f inotify=%d rss_mib=%d candidates=%d ms=%d",
			c.ID, c.Agent, c.AgentProfile, tierNames[tier], reasons, idleMin, cand.score, cand.cost.Inotify, cand.cost.RSSMiB,
			len(candidates), time.Since(started).Milliseconds())
		title := c.Title
		if title == "" {
			title = c.Name
		}
		autoDormant.Lock()
		autoDormant.recent = append([]autoDormantEvent{{ID: c.ID, Title: title, Agent: c.Agent, Tier: tierNames[tier],
			Reasons: reasons, IdleMin: idleMin, Score: cand.score, Inotify: cand.cost.Inotify, RSSMiB: cand.cost.RSSMiB,
			At: now.UnixMilli()}}, autoDormant.recent...)
		if len(autoDormant.recent) > autoDormantRecentKeep {
			autoDormant.recent = autoDormant.recent[:autoDormantRecentKeep]
		}
		autoDormant.Unlock()
	}
	return slept
}

// dormantLoginShell mirrors managed-shell-lib.sh resolve_login_shell.
func dormantLoginShell() string {
	for _, s := range []string{os.Getenv("WEZTERM_MANAGED_SHELL"), os.Getenv("SHELL"), "/bin/zsh", "/usr/bin/zsh", "/bin/bash"} {
		if s == "" {
			continue
		}
		if info, err := os.Stat(s); err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
			return s
		}
	}
	return "/bin/sh"
}

// autoDormantPane: the live, resumable agent pane of a card. A pane that
// cannot be recovered afterwards (no transcript, disabled profile) stays up.
func autoDormantPane(id string) (attention.Entry, tmuxPaneSnap, bool) {
	active, recent, err := attention.Read()
	if err != nil {
		return attention.Entry{}, tmuxPaneSnap{}, false
	}
	entries, snap, closed := liveSessionsWithContext(active, recent)
	e, ok := entries[id]
	if !ok || closed[id] || isPendingSessionID(id) || !attention.SessionIDPattern.MatchString(id) {
		return e, tmuxPaneSnap{}, false
	}
	p := snap[e.TmuxSocket+"|"+e.TmuxPane]
	if p.id == "" || p.pid <= 0 || p.dormant || p.agentSessionID != id || p.session != e.TmuxSession {
		return e, p, false
	}
	if !paneHasLauncherArgFromPID(p.pid) {
		return e, p, false // already a plain shell
	}
	path, family := findTranscript(id)
	if _, ok := recoverProfile(p, family); path == "" || !ok {
		return e, p, false
	}
	return e, p, true
}

// sleepSession replaces the agent with a login shell in the same pane. The
// pane keeps its pin and role, so session.restart {recover:true} resumes it.
// The tmux conditional re-checks the pane in the queue that replaces it.
func sleepSession(id, reason string) error {
	e, p, ok := autoDormantPane(id)
	if !ok {
		return errors.New("pane is no longer a resumable agent")
	}
	// the agent's processes are recorded first: respawn-pane only sends
	// SIGHUP, which agy ignores (pane_reap.go)
	replace := paneReplacement{socket: e.TmuxSocket, pane: p.id, via: "auto_dormant", session: id,
		oldPID: p.pid, snapshot: snapshotPaneTree(p.pid)}
	condition := fmt.Sprintf("#{&&:#{==:#{pane_pid},%d},#{==:#{@wezterm_agent_session_id},%s}}", p.pid, id)
	command := strings.Join([]string{
		fmt.Sprintf("set-option -p -t %s @wezdeck_dormant 1", p.id),
		fmt.Sprintf("set-option -p -t %s @wezdeck_dormant_reason %s", p.id, strconv.Quote(reason)),
		fmt.Sprintf("set-option -p -t %s @wezdeck_dormant_at %d", p.id, time.Now().UnixMilli()),
		// the agent is gone: the worktree is free (agent-worktree-guard.sh)
		fmt.Sprintf("set-option -p -u -t %s @wezdeck_agent_tree", p.id),
		fmt.Sprintf("respawn-pane -k -t %s -c %s %s", p.id, strconv.Quote(p.cwd), strconv.Quote(dormantLoginShell()+" -l")),
	}, " ; ")
	out, err := tmux.Command(e.TmuxSocket, "if-shell", "-F", "-t", p.id, condition,
		command, "display-message -p dormant_target_changed").CombinedOutput()
	if err != nil {
		return fmt.Errorf("tmux: %v: %s", err, strings.TrimSpace(string(out)))
	}
	if strings.Contains(string(out), "dormant_target_changed") {
		return errors.New("the terminal changed before it could sleep")
	}
	// dormant only once the old agent is really gone: a survivor still
	// holds its inotify instances and memory
	if err := replace.finish(); err != nil {
		for _, opt := range []string{"@wezdeck_dormant", "@wezdeck_dormant_reason", "@wezdeck_dormant_at"} {
			_ = tmux.Command(e.TmuxSocket, "set-option", "-p", "-u", "-t", p.id, opt).Run()
		}
		return err
	}
	return nil
}

func runAutoDormant(ctx context.Context) {
	// orphans an older relay left behind are swept whether or not auto
	// dormancy is on (WEZDECK_ORPHAN_REAP=0: log only)
	sweepDormantPaneOrphans(ctx)
	if !autoDormantEnabled() {
		hostlog.Logf("auto_dormant", "outcome=disabled")
		return
	}
	ticker := time.NewTicker(autoDormantEvery)
	defer ticker.Stop()
	deps := autoDormantDeps{
		read: func() hostResourceStatus {
			invalidateInotifyCache()
			return readHostResources()
		},
		list: func() ([]sessionCard, error) {
			res, err := listSessions()
			if err != nil {
				return nil, err
			}
			return res.(map[string]any)["sessions"].([]sessionCard), nil
		},
		probe: func(c sessionCard) (paneCost, bool) {
			_, p, ok := autoDormantPane(c.ID)
			if !ok {
				return paneCost{}, false
			}
			return paneTreeCost(p.pid), true
		},
		sleep: func(c sessionCard, reason string) error { return sleepSession(c.ID, reason) },
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			autoDormantTick(time.Now(), deps)
		}
	}
}
