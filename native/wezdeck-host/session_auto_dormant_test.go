package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/tmux"
)

func resetAutoDormant(t *testing.T) {
	t.Helper()
	reset := func() {
		autoDormant.Lock()
		autoDormant.recent, autoDormant.starved = nil, false
		autoDormant.Unlock()
		recoveredMu.Lock()
		recoveredAt = map[string]time.Time{}
		recoveredMu.Unlock()
	}
	reset()
	t.Cleanup(reset)
	// an empty outbox: lastSentAt and pending work read it
	t.Setenv("WEZDECK_SENT_MESSAGES", filepath.Join(t.TempDir(), "sent.json"))
	t.Setenv("WEZDECK_DEFERRED_MESSAGES", filepath.Join(t.TempDir(), "deferred.json"))
}

func idleCard(id string, now time.Time, idleFor time.Duration) sessionCard {
	at := now.Add(-idleFor).UnixMilli()
	return sessionCard{ID: id, Agent: "claude", Status: "idle", TmuxPane: "%" + id, Detached: true,
		OrderAt: at, TS: at, DeskIdleS: -1}
}

func memSample(now time.Time, level string, used float64) hostResourceStatus {
	var res hostResourceStatus
	res.Memory.Level, res.Memory.UsedPct, res.Memory.SampledAt, res.Memory.LoadLevel = level, used, now.UnixMilli(), "ok"
	return res
}

func TestAutoDormantPressureTiers(t *testing.T) {
	now := time.Now()
	cfg := readAutoDormantConfig()
	tierOf := func(res hostResourceStatus) int {
		tier, _, _ := autoDormantPressure(res, now, cfg)
		return tier
	}
	if got := tierOf(hostResourceStatus{}); got != tierOK {
		t.Fatalf("no sample is ok, got %d", got)
	}
	cases := []struct {
		name string
		res  hostResourceStatus
		want int
	}{
		{"inotify 102/128", hostResourceStatus{Inotify: inotifyUsage{Used: 102, Limit: 128}}, tierOK},
		{"inotify 103/128 ≥ 80%", hostResourceStatus{Inotify: inotifyUsage{Used: 103, Limit: 128}}, tierTight},
		{"inotify 122/128 ≥ 95%", hostResourceStatus{Inotify: inotifyUsage{Used: 122, Limit: 128}}, tierCritical},
		{"memory warn", memSample(now, "warn", 87), tierTight},
		{"memory crit", memSample(now, "crit", 95), tierCritical},
	}
	for _, c := range cases {
		if got := tierOf(c.res); got != c.want {
			t.Errorf("%s: tier %d, want %d", c.name, got, c.want)
		}
	}
	res := memSample(now, "ok", 50)
	psi := 15.0
	res.Memory.PSIMemory = &psi
	if got := tierOf(res); got != tierTight {
		t.Errorf("memory psi 15%% is tight, got %d", got)
	}
	psi = 45
	if got := tierOf(res); got != tierCritical {
		t.Errorf("memory psi 45%% is critical, got %d", got)
	}
	res = memSample(now, "ok", 50)
	res.Memory.LoadLevel = "crit"
	if got := tierOf(res); got != tierTight {
		t.Errorf("load crit alone is only tight, got %d", got)
	}
	res = memSample(now.Add(-5*time.Minute), "crit", 95)
	if got := tierOf(res); got != tierOK {
		t.Errorf("a stale memory sample is not pressure, got %d", got)
	}
	res = memSample(now, "warn", 87)
	res.Inotify = inotifyUsage{Used: 50, Limit: 128}
	if tier, inTier, reasons := autoDormantPressure(res, now, cfg); tier != tierTight || inTier != tierOK || reasons != "memory warn 87%" {
		t.Errorf("memory-driven tier: %d %d %q", tier, inTier, reasons)
	}
	t.Setenv("WEZDECK_AUTO_DORMANT_INOTIFY_TIGHT_PCT", "50")
	t.Setenv("WEZDECK_AUTO_DORMANT_TIGHT_IDLE_MIN", "30")
	cfg = readAutoDormantConfig()
	if tier, _, _ := autoDormantPressure(hostResourceStatus{Inotify: inotifyUsage{Used: 70, Limit: 128}}, now, cfg); tier != tierTight || cfg.minIdle(tierTight) != 30*time.Minute {
		t.Errorf("thresholds are configurable: tier %d minIdle %v", tier, cfg.minIdle(tierTight))
	}
}

func TestAutoDormantEligibleHardProtections(t *testing.T) {
	now := time.Now()
	none := func(string) bool { return false }
	ok := idleCard("a", now, time.Hour)
	if !autoDormantEligible(ok, none) {
		t.Fatal("an idle detached card should be eligible")
	}
	cases := map[string]func(c *sessionCard){
		"attached at the desk":  func(c *sessionCard) { c.Detached = false },
		"running":               func(c *sessionCard) { c.Status = "running" },
		"waiting for an answer": func(c *sessionCard) { c.Status, c.WaitingKind = "waiting", "question" },
		"question on idle row":  func(c *sessionCard) { c.WaitingKind = "permission" },
		"printing output":       func(c *sessionCard) { c.RunningKind = "tool" },
		"background task":       func(c *sessionCard) { c.Background = make([]attention.BgTask, 1) },
		"restart pending":       func(c *sessionCard) { c.RestartPending = true },
		"no pane":               func(c *sessionCard) { c.TmuxPane = "" },
	}
	for name, mutate := range cases {
		c := ok
		mutate(&c)
		if autoDormantEligible(c, none) {
			t.Errorf("%s: must not sleep", name)
		}
	}
	if autoDormantEligible(ok, func(string) bool { return true }) {
		t.Error("a session with unsent messages must not sleep")
	}
}

// Opening a session on the Web reads its detail; that is not activity.
// Idle time comes from the agent's turns, sends, manual resumes and desk
// typing only.
func TestAutoDormantIdleIgnoresDetailReads(t *testing.T) {
	resetAutoDormant(t)
	now := time.Now()
	c := idleCard("a", now, 3*time.Hour)
	if got := sessionIdleFor(c, now); got < 3*time.Hour-time.Second {
		t.Fatalf("a detail read must not count as activity, idle %v", got)
	}
	c.DeskIdleS = 600
	if got := sessionIdleFor(c, now); got != 10*time.Minute {
		t.Fatalf("desk typing is activity, idle %v", got)
	}
	c.DeskIdleS = -1
	markRecovered("a")
	if got := sessionIdleFor(c, time.Now()); got > time.Second {
		t.Fatalf("a manual resume is activity, idle %v", got)
	}
}

func TestAutoDormantScoreOrdersByPayoff(t *testing.T) {
	agy := autoDormantScore(5*time.Hour, paneCost{Inotify: 7, RSSMiB: 400})
	claude := autoDormantScore(15*time.Minute, paneCost{Inotify: 1, RSSMiB: 300})
	oldClaude := autoDormantScore(5*time.Hour, paneCost{Inotify: 1, RSSMiB: 300})
	if !(agy > oldClaude && oldClaude > claude) {
		t.Fatalf("idle agy > idle claude > just-idle claude: %.1f %.1f %.1f", agy, oldClaude, claude)
	}
	if autoDormantScore(time.Hour, paneCost{}) <= 0 {
		t.Fatal("a costless idle session still ranks by idle time")
	}
}

func tickDeps(read func() hostResourceStatus, cards []sessionCard, costs map[string]paneCost, slept *[]string, onSleep func()) autoDormantDeps {
	return autoDormantDeps{
		read: read,
		list: func() ([]sessionCard, error) { return cards, nil },
		probe: func(c sessionCard) (paneCost, bool) {
			cost, ok := costs[c.ID]
			return cost, ok
		},
		sleep: func(c sessionCard, reason string) error {
			*slept = append(*slept, c.ID)
			if onSleep != nil {
				onSleep()
			}
			return nil
		},
	}
}

// Tight: only sessions idle ≥ 2 h; best payoff first; re-measured after
// each, stopping as soon as the tier drops.
func TestAutoDormantTickTightBestPayoffUntilTierDrops(t *testing.T) {
	resetAutoDormant(t)
	now := time.Now()
	used := 110
	cards := []sessionCard{
		idleCard("claude-old", now, 6*time.Hour),
		idleCard("agy-old", now, 3*time.Hour),
		idleCard("claude-recent", now, 40*time.Minute),
		idleCard("busy", now, 9*time.Hour),
	}
	cards[1].Agent = "agy"
	cards[3].Status = "running"
	costs := map[string]paneCost{"claude-old": {1, 300}, "agy-old": {7, 400}, "claude-recent": {1, 300}, "busy": {1, 300}}
	var slept []string
	deps := tickDeps(func() hostResourceStatus { return hostResourceStatus{Inotify: inotifyUsage{Used: used, Limit: 128}} },
		cards, costs, &slept, func() { used -= 7 })
	if n := autoDormantTick(now, deps); n != 2 {
		t.Fatalf("110 → 103 (still tight) → 96 (ok): two sleeps, got %d (%v)", n, slept)
	}
	if strings.Join(slept, ",") != "agy-old,claude-old" {
		t.Fatalf("the idle agy pays most and goes first; recent and busy stay: %v", slept)
	}
	st := readAutoDormantStatus(hostResourceStatus{Inotify: inotifyUsage{Used: used, Limit: 128}}, now)
	if st.Tier != "ok" || len(st.Recent) != 2 {
		t.Fatalf("status: %#v", st)
	}
	ev := st.Recent[1]
	if ev.ID != "agy-old" || ev.Tier != "tight" || ev.Reasons != "inotify 110/128" || ev.IdleMin != 180 || ev.Inotify != 7 || ev.Score <= 0 {
		t.Fatalf("event carries tier, reasons, idle, score and cost: %#v", ev)
	}
}

// Critical: sessions idle ≥ 10 min qualify too.
func TestAutoDormantTickCriticalTakesRecentlyIdle(t *testing.T) {
	resetAutoDormant(t)
	now := time.Now()
	used := 124
	cards := []sessionCard{idleCard("recent", now, 15*time.Minute), idleCard("fresh", now, 5*time.Minute)}
	var slept []string
	deps := tickDeps(func() hostResourceStatus { return hostResourceStatus{Inotify: inotifyUsage{Used: used, Limit: 128}} },
		cards, map[string]paneCost{"recent": {1, 100}, "fresh": {1, 100}}, &slept, func() { used -= 30 })
	if n := autoDormantTick(now, deps); n != 1 || slept[0] != "recent" {
		t.Fatalf("critical takes the 15-min-idle session, not the 5-min one: %v", slept)
	}
	// the same host at tight leaves the 15-min session alone
	used, slept = 110, nil
	if n := autoDormantTick(now, deps); n != 0 {
		t.Fatalf("tight needs 2 h idle, got %v", slept)
	}
}

// Memory is sampled by oom-guard, not this tick: one sleep per tick.
func TestAutoDormantTickMemoryOnePerTick(t *testing.T) {
	resetAutoDormant(t)
	now := time.Now()
	var slept []string
	deps := tickDeps(func() hostResourceStatus { return memSample(now, "crit", 95) },
		[]sessionCard{idleCard("a", now, time.Hour), idleCard("b", now, 2*time.Hour)},
		map[string]paneCost{"a": {}, "b": {}}, &slept, nil)
	if got := autoDormantTick(now, deps); got != 1 || slept[0] != "b" {
		t.Fatalf("memory pressure sleeps one per tick, got %v", slept)
	}
}

func TestAutoDormantTickSkipsUnreadyAndFailures(t *testing.T) {
	resetAutoDormant(t)
	now := time.Now()
	deps := autoDormantDeps{
		read: func() hostResourceStatus { return hostResourceStatus{Inotify: inotifyUsage{Used: 128, Limit: 128}} },
		list: func() ([]sessionCard, error) {
			return []sessionCard{idleCard("shell", now, 5*time.Hour), idleCard("fails", now, 4*time.Hour), idleCard("ok", now, 3*time.Hour)}, nil
		},
		probe: func(c sessionCard) (paneCost, bool) { return paneCost{}, c.ID != "shell" },
		sleep: func(c sessionCard, _ string) error {
			if c.ID == "fails" {
				return errors.New("target changed")
			}
			return nil
		},
	}
	if got := autoDormantTick(now, deps); got != 1 {
		t.Fatalf("one failure is skipped, the next candidate sleeps; got %d", got)
	}
	st := readAutoDormantStatus(hostResourceStatus{}, now)
	if len(st.Recent) != 1 || st.Recent[0].ID != "ok" {
		t.Fatalf("only the slept session is listed, got %#v", st.Recent)
	}
}

func TestPaneTreeCostCountsOwnProcess(t *testing.T) {
	cost := paneTreeCost(os.Getpid())
	if cost.RSSMiB <= 0 {
		t.Fatalf("the test process has RSS, got %#v", cost)
	}
}

// The real pane: a live agent under primary-pane-wrapper.sh becomes a
// pinned login shell marked dormant with its reason, the detail offers it
// for on-open resume, and recovery starts the agent again.
func TestSleepSessionLeavesResumableDormantShell(t *testing.T) {
	resetAutoDormant(t)
	dir, socket, pane, attention := restartFixture(t)
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_AGENT_PROFILE_SETTINGS_DIR", filepath.Join(dir, "agent-profiles"))
	t.Setenv("WEZTERM_MANAGED_SHELL", "/bin/bash")
	const id = "77777777-8888-9999-aaaa-bbbbbbbbbbbb"
	old := time.Now().Add(-2 * time.Hour).UnixMilli()
	doc := fmt.Sprintf(`{"entries":{%q:{"session_id":%q,"tmux_socket":%q,"tmux_session":"work","tmux_pane":%q,"status":"idle","ts":%d,"agent_name":"claude"}}}`,
		id, id, socket, pane, old)
	if err := os.WriteFile(attention, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) string {
		t.Helper()
		out, err := tmux.Command(socket, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	t.Setenv("WEZDECK_REPO", dir)
	runtimeDir := filepath.Join(dir, "scripts", "runtime")
	if err := os.MkdirAll(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	// no exec: the wrapper stays in the pane's process tree, as in production
	wrapper := filepath.Join(runtimeDir, "primary-pane-wrapper.sh")
	if err := os.WriteFile(wrapper, []byte("\"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	claude := filepath.Join(dir, "pane-bin", "claude")
	run("respawn-pane", "-k", "-t", pane, fmt.Sprintf("bash %q %q 600", wrapper, claude))
	run("set-option", "-p", "-t", pane, "@wezterm_agent_session_id", id)
	run("set-option", "-p", "-t", pane, "@wezterm_pane_role", "agent-cli:claude")
	run("set-option", "-p", "-t", pane, "@wezdeck_agent_tree", dir)
	project := filepath.Join(dir, ".claude", "projects", "-work")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	line := `{"type":"user","cwd":"/work","message":{"role":"user","content":"hi"}}` + "\n"
	if err := os.WriteFile(filepath.Join(project, id+".jsonl"), []byte(line), 0600); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, _, ok := autoDormantPane(id); ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the wrapped agent pane should be a sleep candidate")
		}
		time.Sleep(50 * time.Millisecond)
	}

	if err := sleepSession(id, "tight: inotify 120/128"); err != nil {
		t.Fatalf("sleep: %v", err)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_dormant"); got != "1" {
		t.Fatalf("slept pane must be marked dormant, got %q", got)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_dormant_reason"); got != "tight: inotify 120/128" {
		t.Fatalf("reason, got %q", got)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezdeck_agent_tree"); got != "" {
		t.Fatalf("worktree guard must be released, got %q", got)
	}
	if got := run("show-options", "-p", "-v", "-q", "-t", pane, "@wezterm_agent_session_id"); got != id {
		t.Fatalf("the pin must survive, got %q", got)
	}
	var d map[string]any
	deadline = time.Now().Add(3 * time.Second)
	for {
		result, err := sessionDetail(json.RawMessage(fmt.Sprintf(`{"id":%q}`, id)))
		if err != nil {
			t.Fatal(err)
		}
		d = result.(map[string]any)
		if d["dormant"] == true || time.Now().After(deadline) {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if d["read_only"] != true || d["can_recover"] != true || d["dormant"] != true || d["dormant_reason"] != "tight: inotify 120/128" {
		t.Fatalf("slept pane should be a dormant, recoverable shell, got %#v", d)
	}
	if _, _, ok := autoDormantPane(id); ok {
		t.Fatal("a dormant shell is not a sleep candidate again")
	}
	if err := sleepSession(id, "tight: inotify 120/128"); err == nil {
		t.Fatal("sleeping a dormant shell must fail")
	}

	launcher := fmt.Sprintf("[[ \"$WEZDECK_RESUME_SESSION_ID\" == %q && \"$1\" == claude ]] || exit 1\nsleep 0.3\nprintf 'Claude ready\\n'\nexec %q 60\n", id, claude)
	if err := os.WriteFile(filepath.Join(runtimeDir, "agent-launcher.sh"), []byte(launcher), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := restartSession(json.RawMessage(fmt.Sprintf(`{"id":%q,"recover":true}`, id))); err != nil {
		t.Fatalf("slept session should resume: %v", err)
	}
	for _, opt := range []string{"@wezdeck_dormant", "@wezdeck_dormant_reason", "@wezdeck_dormant_at"} {
		if got := run("show-options", "-p", "-v", "-q", "-t", pane, opt); got != "" {
			t.Fatalf("a resumed pane must drop %s, got %q", opt, got)
		}
	}
}
