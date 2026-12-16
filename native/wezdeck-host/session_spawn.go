package main

// `wezdeck session spawn` / `wezdeck session group`: one conversation that
// grew several unrelated tasks hands them to a group of fresh interactive
// sessions, across repositories (docs/session-groups.md).
//
// The agent writes a plan; without --confirm the command only prints what it
// would do, plus a code over that exact plan. The code is what the user said
// yes to: an edited plan has another one, so nothing unseen gets started.

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const (
	spawnTasksMax = 6
	// an interactive agent with its language servers; WEZDECK_SPAWN_MEM_MB pins it
	spawnTaskMemMB  = 1500
	spawnMemFloorMB = 2048
)

const (
	spawnBaseOrigin  = "origin"  // the repository's latest origin/HEAD
	spawnBaseCurrent = "current" // the leader's commit: follow-up work only
)

var spawnKeyPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,30}$`)

type spawnTask struct {
	Key       string   `json:"key"`
	Title     string   `json:"title"`
	Repo      string   `json:"repo"`
	Goal      string   `json:"goal"`
	Context   string   `json:"context,omitempty"`
	Decisions []string `json:"decisions,omitempty"`
	Files     []string `json:"files,omitempty"`
	Done      []string `json:"done"`
	Base      string   `json:"base,omitempty"`
	DependsOn []string `json:"depends_on,omitempty"`
	Env       []string `json:"env,omitempty"`
	Agent     string   `json:"agent,omitempty"`
}

type spawnPlan struct {
	Group      string      `json:"group"`
	Background string      `json:"background,omitempty"`
	Tasks      []spawnTask `json:"tasks"`
}

// spawnLeader: the session that splits its work. ID is empty when the command
// runs outside an agent session (the plan then cannot use base "current").
type spawnLeader struct {
	ID         string `json:"session_id,omitempty"`
	Repo       string `json:"repo,omitempty"`
	Worktree   string `json:"worktree,omitempty"`
	Transcript string `json:"transcript,omitempty"`
	// Joined: its checkout took the group's name, so its row is the group's
	Joined bool `json:"joined,omitempty"`
	live   bool
}

func readSpawnPlan(path string, stdin io.Reader) (spawnPlan, error) {
	var plan spawnPlan
	if path == "-" {
		dec := json.NewDecoder(stdin)
		dec.DisallowUnknownFields()
		return plan, wrapPlanErr(dec.Decode(&plan))
	}
	f, err := os.Open(path)
	if err != nil {
		return plan, err
	}
	defer f.Close()
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	err = dec.Decode(&plan)
	return plan, wrapPlanErr(err)
}

func wrapPlanErr(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("the plan is not valid JSON: %w", err)
}

// resolveSpawnRepo: a path (any checkout of it), the directory name, or the
// label / alias the web console shows — always one of the repositories worked in.
func resolveSpawnRepo(asked string, repos []repoChoice) (string, error) {
	asked = strings.TrimSpace(asked)
	if asked == "." || strings.HasPrefix(asked, "/") || strings.HasPrefix(asked, "~/") {
		path := asked
		if rest, ok := strings.CutPrefix(asked, "~/"); ok {
			home, _ := os.UserHomeDir()
			path = filepath.Join(home, rest)
		}
		if path == "." {
			path, _ = os.Getwd()
		}
		_, root, _ := gitRepoMeta(path)
		for _, r := range repos {
			if root != "" && r.Root == root {
				return root, nil
			}
		}
		return "", fmt.Errorf("%s is not a repository you work in", asked)
	}
	var found []string
	names := make([]string, 0, len(repos))
	for _, r := range repos {
		names = append(names, filepath.Base(r.Root))
		if asked != "" && (asked == filepath.Base(r.Root) || asked == r.Label || asked == repoLabelFor(r.Root)) {
			found = append(found, r.Root)
		}
	}
	switch len(found) {
	case 1:
		return found[0], nil
	case 0:
		return "", fmt.Errorf("unknown repository %q (known: %s)", asked, strings.Join(names, ", "))
	default:
		return "", fmt.Errorf("repository %q is ambiguous, give its path: %s", asked, strings.Join(found, ", "))
	}
}

// normalizeSpawnPlan validates the plan and resolves names in place, so the
// preview, the code and the launch all read the same thing.
func normalizeSpawnPlan(plan *spawnPlan, leader spawnLeader, repos []repoChoice) error {
	plan.Group = strings.TrimSpace(plan.Group)
	plan.Background = strings.TrimSpace(plan.Background)
	if !validSubject(plan.Group) {
		return fmt.Errorf("group: needs a name of 1–%d characters, one line", subjectMax)
	}
	if len(plan.Tasks) == 0 || len(plan.Tasks) > spawnTasksMax {
		return fmt.Errorf("tasks: needs 1–%d tasks", spawnTasksMax)
	}
	byKey := map[string]int{}
	for i := range plan.Tasks {
		t := &plan.Tasks[i]
		if !spawnKeyPattern.MatchString(t.Key) {
			return fmt.Errorf("task %d: key needs a-z, 0-9 and dashes (at most 31)", i+1)
		}
		if _, taken := byKey[t.Key]; taken {
			return fmt.Errorf("task %s: duplicate key", t.Key)
		}
		byKey[t.Key] = i
		t.Title, t.Goal, t.Context = strings.TrimSpace(t.Title), strings.TrimSpace(t.Goal), strings.TrimSpace(t.Context)
		if !validSubject(t.Title) {
			return fmt.Errorf("task %s: title needs 1–%d characters, one line", t.Key, subjectMax)
		}
		if t.Goal == "" {
			return fmt.Errorf("task %s: goal is missing", t.Key)
		}
		if len(t.Done) == 0 {
			return fmt.Errorf("task %s: done is missing — say how the session knows it is finished", t.Key)
		}
		repo, err := resolveSpawnRepo(t.Repo, repos)
		if err != nil {
			return fmt.Errorf("task %s: %w", t.Key, err)
		}
		t.Repo = repo
		switch t.Base {
		case "":
			t.Base = spawnBaseOrigin
		case spawnBaseOrigin:
		case spawnBaseCurrent:
			if !leader.live || leader.Repo != t.Repo {
				return fmt.Errorf("task %s: base \"current\" needs the leading session's own repository", t.Key)
			}
		default:
			return fmt.Errorf("task %s: base is \"origin\" or \"current\"", t.Key)
		}
		t.Agent = strings.ToLower(strings.TrimSpace(t.Agent))
		if t.Agent == "" {
			if t.Agent, _, err = repoAgentProfile(t.Repo); err != nil {
				return fmt.Errorf("task %s: %w", t.Key, err)
			}
		}
		if err := validateNewSessionAgent(t.Agent, false); err != nil {
			return fmt.Errorf("task %s: %w", t.Key, err)
		}
	}
	for _, t := range plan.Tasks {
		for _, dep := range t.DependsOn {
			if _, ok := byKey[dep]; !ok || dep == t.Key {
				return fmt.Errorf("task %s: depends on unknown task %q", t.Key, dep)
			}
		}
	}
	if cycle := spawnCycle(plan.Tasks, byKey); cycle != "" {
		return fmt.Errorf("task %s: its dependencies form a cycle", cycle)
	}
	for _, t := range plan.Tasks {
		if n := utf8.RuneCountInString(spawnBrief(*plan, t, "g-00000000", leader)); n > promptMax {
			return fmt.Errorf("task %s: the handoff is %d characters, at most %d — point to files instead of quoting them", t.Key, n, promptMax)
		}
	}
	return nil
}

func spawnCycle(tasks []spawnTask, byKey map[string]int) string {
	state := make([]int, len(tasks)) // 1 on the path, 2 finished
	var visit func(i int) bool
	visit = func(i int) bool {
		if state[i] != 0 {
			return state[i] == 1
		}
		state[i] = 1
		for _, dep := range tasks[i].DependsOn {
			if visit(byKey[dep]) {
				return true
			}
		}
		state[i] = 2
		return false
	}
	for i := range tasks {
		if visit(i) {
			return tasks[i].Key
		}
	}
	return ""
}

func spawnConfirmCode(plan spawnPlan, leader spawnLeader) string {
	body, _ := json.Marshal(struct {
		Plan   spawnPlan
		Leader string
	}{plan, leader.ID})
	return fmt.Sprintf("%x", sha256.Sum256(body))[:8]
}

// spawnWarning: what separate checkouts do not isolate. Keys are the tasks it
// is about, so the web card drops it when one of them is unticked.
type spawnWarning struct {
	Kind string   `json:"kind"` // files | env | dirty
	Keys []string `json:"keys"`
	What string   `json:"what,omitempty"`
}

func (w spawnWarning) String() string {
	switch w.Kind {
	case "files":
		return fmt.Sprintf("%s 都会碰 %s，合并时可能冲突", strings.Join(w.Keys, " 和 "), w.What)
	case "env":
		return fmt.Sprintf("%s 都要用环境 %s，需要错开", strings.Join(w.Keys, " 和 "), w.What)
	}
	return "当前会话有未提交的改动，新会话从最近一次提交开始，看不到这些改动"
}

func spawnWarnings(plan spawnPlan, leader spawnLeader) []spawnWarning {
	out := []spawnWarning{}
	for i, a := range plan.Tasks {
		for _, b := range plan.Tasks[i+1:] {
			keys := []string{a.Key, b.Key}
			if a.Repo == b.Repo {
				if both := sharedPaths(a.Files, b.Files); len(both) > 0 {
					out = append(out, spawnWarning{"files", keys, strings.Join(both, "、")})
				}
			}
			for _, env := range a.Env {
				for _, other := range b.Env {
					if env == other {
						out = append(out, spawnWarning{"env", keys, env})
					}
				}
			}
		}
	}
	for _, t := range plan.Tasks {
		if t.Base != spawnBaseCurrent {
			continue
		}
		dirty, err := exec.Command("git", "-C", leader.Worktree, "status", "--porcelain").Output()
		if err == nil && len(strings.TrimSpace(string(dirty))) > 0 {
			out = append(out, spawnWarning{Kind: "dirty", Keys: []string{t.Key}})
		}
		break
	}
	return out
}

// sharedPaths: entries where one names the other or a directory above it.
func sharedPaths(a, b []string) []string {
	clean := func(p string) string {
		p, _, _ = strings.Cut(p, "*")
		return strings.Trim(strings.TrimPrefix(strings.TrimSpace(p), "./"), "/")
	}
	var out []string
	for _, x := range a {
		for _, y := range b {
			p, q := clean(x), clean(y)
			if p == "" || q == "" {
				continue
			}
			if p == q || strings.HasPrefix(p, q+"/") {
				out = append(out, p)
			} else if strings.HasPrefix(q, p+"/") {
				out = append(out, q)
			}
		}
	}
	return out
}

func spawnPreview(w io.Writer, plan spawnPlan, leader spawnLeader, code string) {
	fmt.Fprintf(w, "会话组「%s」：新开 %d 个交互会话，各用独立工作树\n", plan.Group, len(plan.Tasks))
	for i, t := range plan.Tasks {
		base := "最新主线"
		if t.Base == spawnBaseCurrent {
			base = "当前会话的提交"
		}
		fmt.Fprintf(w, "\n%d. %s（%s）\n   仓库 %s · 从%s开始 · %s\n   目标：%s\n", i+1, t.Title, t.Key, repoLabelFor(t.Repo), base, t.Agent, t.Goal)
		fmt.Fprintf(w, "   完成标准：%s\n", strings.Join(t.Done, "；"))
		if len(t.DependsOn) > 0 {
			fmt.Fprintf(w, "   等待：%s\n", strings.Join(t.DependsOn, "、"))
		}
		if len(t.Env) > 0 {
			fmt.Fprintf(w, "   会用到环境：%s\n", strings.Join(t.Env, "、"))
		}
	}
	if warnings := spawnWarnings(plan, leader); len(warnings) > 0 {
		fmt.Fprintln(w, "\n注意：")
		for _, line := range warnings {
			fmt.Fprintln(w, "- "+line.String())
		}
	}
	fmt.Fprintf(w, "\n还没有创建任何会话。用户同意后加 --confirm %s 执行；用户也可以在网页的这个会话里勾选、修改并启动。\n", code)
}

// spawnBrief is the first message: everything the new session needs without
// reading the leader's whole conversation, which it may still look things up in.
func spawnBrief(plan spawnPlan, t spawnTask, groupID string, leader spawnLeader) string {
	var b strings.Builder
	section := func(title string, lines ...string) {
		var kept []string
		for _, line := range lines {
			if line = strings.TrimSpace(line); line != "" {
				kept = append(kept, line)
			}
		}
		if len(kept) == 0 {
			return
		}
		fmt.Fprintf(&b, "\n## %s\n", title)
		for _, line := range kept {
			if len(lines) > 1 {
				line = "- " + line
			}
			b.WriteString(line + "\n")
		}
	}
	list := func(title string, lines []string) {
		if len(lines) > 0 {
			section(title, append(append([]string(nil), lines...), "")...)
		}
	}
	fmt.Fprintf(&b, "%s\n\n这是从另一个会话拆出来的任务，属于会话组「%s」（%s，任务 %s）。只做这一项。\n", t.Title, plan.Group, groupID, t.Key)
	section("目标", t.Goal)
	section("背景", strings.TrimSpace(plan.Background+"\n\n"+t.Context))
	list("已经定下的结论", t.Decisions)
	list("相关文件", t.Files)
	list("完成标准", t.Done)
	var siblings []string
	for _, other := range plan.Tasks {
		if other.Key != t.Key {
			siblings = append(siblings, fmt.Sprintf("%s：%s（%s）", other.Key, other.Title, repoLabelFor(other.Repo)))
		}
	}
	list("同组的其他任务，不要替它们做", siblings)
	rules := []string{"动手前先对照当前代码核实上面的说法，不一致时以代码为准并告诉用户"}
	if len(t.DependsOn) > 0 {
		rules = append(rules, fmt.Sprintf("依赖 %s：它完成前只做不依赖它的准备，然后停下来告诉用户在等什么", strings.Join(t.DependsOn, "、")))
	}
	if len(t.Env) > 0 {
		rules = append(rules, fmt.Sprintf("会用到环境 %s：同组或同事可能也在用，部署前先和用户确认", strings.Join(t.Env, "、")))
	}
	rules = append(rules, "合并、部署、上线按本仓库规则走，上面没写明的授权不要当作已经同意",
		fmt.Sprintf("同组进展：wezdeck session group %s", groupID))
	if leader.Transcript != "" {
		rules = append(rules, "细节不够时查原会话记录，只检索需要的部分："+leader.Transcript)
	}
	list("约定", rules)
	return strings.TrimSpace(b.String())
}

func memAvailableMB() int {
	path := os.Getenv("WEZDECK_MEMINFO_PATH")
	if path == "" {
		path = "/proc/meminfo"
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return -1 // no /proc (macOS): nothing to judge by
	}
	for _, line := range strings.Split(string(body), "\n") {
		if fields := strings.Fields(line); len(fields) >= 2 && fields[0] == "MemAvailable:" {
			if kb, err := strconv.Atoi(fields[1]); err == nil {
				return kb / 1024
			}
		}
	}
	return -1
}

func checkSpawnMemory(tasks int) error {
	each := spawnTaskMemMB
	if n, err := strconv.Atoi(os.Getenv("WEZDECK_SPAWN_MEM_MB")); err == nil && n > 0 {
		each = n
	}
	free := memAvailableMB()
	if need := tasks*each + spawnMemFloorMB; free >= 0 && free < need {
		return fmt.Errorf("not enough memory for %d sessions: %d MB available, %d MB needed — start fewer, or archive idle sessions first", tasks, free, need)
	}
	return nil
}

// currentSpawnLeader: the session this command runs in. The pane decides,
// since an agent's own id variable goes stale after /new; the variable covers
// agents whose shell has no pane.
func currentSpawnLeader() spawnLeader {
	var leader spawnLeader
	entries, err := liveSessions()
	if err != nil {
		entries = nil
	}
	socket, _, _ := strings.Cut(os.Getenv("TMUX"), ",")
	if pane := os.Getenv("TMUX_PANE"); pane != "" {
		for id, e := range entries {
			if e.TmuxPane == pane && (socket == "" || e.TmuxSocket == socket) {
				leader.ID = id
			}
		}
	}
	if leader.ID == "" {
		leader.ID = firstNonEmpty(os.Getenv("CLAUDE_CODE_SESSION_ID"), os.Getenv("CODEX_THREAD_ID"))
	}
	if leader.ID != "" {
		if _, repo, tree, err := sessionGroupTarget(leader.ID); err == nil {
			leader.Repo, leader.Worktree, leader.live = repo, tree, true
		}
		leader.Transcript, _ = findTranscript(leader.ID)
	}
	if !leader.live {
		cwd, _ := os.Getwd()
		_, leader.Repo, leader.Worktree = gitRepoMeta(cwd)
	}
	return leader
}

// dropLeaderEnv: the launch scripts must see what they see under the relay
// service. The leader's own resume id, profile and pane would otherwise leak
// into the new agents.
func dropLeaderEnv() {
	for _, kv := range os.Environ() {
		key, _, _ := strings.Cut(kv, "=")
		switch {
		case key == "TMUX", key == "TMUX_PANE", key == "CLAUDECODE", key == "CODEX_THREAD_ID",
			key == "MANAGED_AGENT_PROFILE", key == "WEZDECK_AGENT_PROFILE_OVERRIDE",
			key == "WEZDECK_RESUME_SESSION_ID", strings.HasPrefix(key, "CLAUDE_CODE_"):
			_ = os.Unsetenv(key)
		}
	}
}

func jobSnapshot(id string) newSessionJob {
	newJobsMu.Lock()
	defer newJobsMu.Unlock()
	if j := newJobs[id]; j != nil {
		return *j
	}
	return newSessionJob{Stage: "failed", Error: "the job disappeared"}
}

func spawnArgs(m spawnMember, group string, leader spawnLeader) json.RawMessage {
	args := map[string]any{"prompt": m.Prompt, "agent_profile": m.Agent, "group_name": group}
	if m.Base == spawnBaseCurrent {
		args["anchor_session_id"] = leader.ID
	} else {
		args["repo"], args["new_group"] = m.Repo, true
	}
	body, _ := json.Marshal(args)
	return body
}

// launchSpawnGroup starts every member that has not started (only: that one).
// Checkouts are cut one after another (they share each repository's creation
// lock, whose wait is bounded); the agents then boot side by side. Members are
// claimed and written one at a time: the web may retry or remove one while
// another command still launches the rest.
func launchSpawnGroup(w io.Writer, g *spawnGroup, only string) error {
	started := time.Now()
	jobs := map[int]string{}
	record := func(i int, j newSessionJob) error {
		return updateSpawnMember(g, i, func(m *spawnMember) bool {
			m.setStage(j.Stage)
			m.Error, m.SessionID = j.Error, j.SessionID
			m.place(j, g.Leader)
			return true
		})
	}
	for i := range g.Members {
		if only != "" && g.Members[i].Key != only {
			continue
		}
		claimed := false
		if err := updateSpawnMember(g, i, func(m *spawnMember) bool {
			claimed = m.Stage == "planned" || m.Stage == "failed"
			if claimed {
				m.setStage("starting")
				m.Error, m.Job = "", ""
			}
			return claimed
		}); err != nil {
			return err
		}
		if !claimed {
			continue
		}
		res, err := startNewSession(spawnArgs(g.Members[i], g.Name, g.Leader))
		if err != nil {
			if err := record(i, newSessionJob{Stage: "failed", Error: err.Error()}); err != nil {
				return err
			}
			continue
		}
		job, _ := res.(map[string]any)["job"].(string)
		jobs[i] = job
		setJob(job, func(j *newSessionJob) { j.SpawnGroup = g.ID })
		if err := updateSpawnMember(g, i, func(m *spawnMember) bool { m.Job = job; return true }); err != nil {
			return err
		}
		for {
			if s := jobSnapshot(job).Stage; s != "creating" && s != "worktree" {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
		// the list ties the session to its group by this checkout from here on
		if err := updateSpawnMember(g, i, func(m *spawnMember) bool {
			m.place(jobSnapshot(job), g.Leader)
			return true
		}); err != nil {
			return err
		}
	}
	for open := len(jobs); open > 0; time.Sleep(100 * time.Millisecond) {
		for i, job := range jobs {
			if job == "" {
				continue
			}
			if j := jobSnapshot(job); j.Stage == "done" || j.Stage == "failed" {
				if err := record(i, j); err != nil {
					return err
				}
				jobs[i] = ""
				open--
			}
		}
	}
	failed := 0
	for i, m := range g.Members {
		_, tried := jobs[i]
		if m.Stage == "failed" || (tried && m.Stage != "done") {
			failed++
		}
	}
	hostlog.Logf("session_spawn", "group=%s leader=%q tasks=%d launched=%d failed=%d ms=%d",
		g.ID, g.Leader.ID, len(g.Members), len(jobs), failed, time.Since(started).Milliseconds())
	printSpawnGroup(w, *g, nil)
	if failed > 0 {
		return fmt.Errorf("%d of %d sessions did not start; retry them with: wezdeck session spawn --retry %s", failed, len(g.Members), g.ID)
	}
	return nil
}

// recordSpawnGroup turns a confirmed plan into a group whose members are
// planned. code is the proposal's: an edit made on the web keeps it, so the
// same proposal starts once wherever it is confirmed.
func recordSpawnGroup(plan spawnPlan, leader spawnLeader, code string) (spawnGroup, error) {
	now := time.Now().UnixMilli()
	g := spawnGroup{ID: "g-" + newDiagID()[:8], Name: plan.Group, Code: code, CreatedAt: now, Leader: leader}
	for _, t := range plan.Tasks {
		g.Members = append(g.Members, spawnMember{
			Key: t.Key, Title: t.Title, Repo: t.Repo, Agent: t.Agent, Base: t.Base,
			DependsOn: t.DependsOn, Env: t.Env, Stage: "planned", StageAt: now,
			Prompt: spawnBrief(plan, t, g.ID, leader),
		})
	}
	// the leader's row joins its group; a main checkout is nobody's task
	joins := leader.live && leader.Worktree != leader.Repo
	if err := addSpawnGroup(g); err != nil {
		return g, err
	}
	if joins && nameAnchorGroup(leader.Repo, leader.Worktree, plan.Group) {
		g.Leader.Joined = true
		if err := changeSpawnGroups(func(doc *spawnGroupFile) error {
			for i := range doc.Groups {
				if doc.Groups[i].ID == g.ID {
					doc.Groups[i].Leader.Joined = true
				}
			}
			return nil
		}); err != nil {
			return g, err
		}
	}
	return g, nil
}

func runSessionSpawn(args []string, stdin io.Reader, w io.Writer) error {
	fs := flag.NewFlagSet("spawn", flag.ContinueOnError)
	planPath := fs.String("plan", "", "plan JSON file, - for stdin")
	confirm := fs.String("confirm", "", "the code the preview printed")
	retry := fs.String("retry", "", "group id whose failed members start again")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 || (*planPath == "") == (*retry == "") {
		return errors.New("usage: wezdeck session spawn --plan FILE [--confirm CODE] | --retry GROUP_ID")
	}
	if *retry != "" {
		g, err := findSpawnGroup(*retry)
		if err != nil {
			return err
		}
		waiting := 0
		for _, m := range g.Members {
			if m.Stage == "planned" || m.Stage == "failed" {
				waiting++
			}
		}
		if waiting == 0 {
			return errors.New("no failed member to start again")
		}
		if err := checkSpawnMemory(waiting); err != nil {
			return err
		}
		dropLeaderEnv()
		return launchSpawnGroup(w, &g, "")
	}
	plan, err := readSpawnPlan(*planPath, stdin)
	if err != nil {
		return err
	}
	leader := currentSpawnLeader()
	if err := normalizeSpawnPlan(&plan, leader, knownRepos()); err != nil {
		return err
	}
	code := spawnConfirmCode(plan, leader)
	if *confirm == "" {
		hostlog.Logf("session_spawn", "action=preview leader=%q tasks=%d code=%s", leader.ID, len(plan.Tasks), code)
		spawnPreview(w, plan, leader, code)
		// the web card is an extra way to confirm: the chat works without it
		if err := saveSpawnProposal(plan, leader, code); err != nil {
			hostlog.Logf("session_spawn", "action=propose code=%s outcome=failed err=%q", code, hostlog.ErrText(err))
		}
		return nil
	}
	if *confirm != code {
		return errors.New("the plan is not the one that was confirmed; preview it again")
	}
	if err := checkSpawnMemory(len(plan.Tasks)); err != nil {
		return err
	}
	g, err := recordSpawnGroup(plan, leader, code)
	if err != nil {
		return err
	}
	dropLeaderEnv()
	return launchSpawnGroup(w, &g, "")
}
