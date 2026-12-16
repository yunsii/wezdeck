package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// two known repositories and a stand-in for open-task-window that opens one
// `cat` pane per checkout; a name in $FAIL_REPO fails while that file exists
func spawnFixture(t *testing.T) (repoA, repoB, socket string) {
	t.Helper()
	repoA, socket = newSessionFixture(t)
	dir := filepath.Dir(repoA)
	repoB = filepath.Join(dir, "other")
	if out, err := exec.Command("git", "init", "-q", repoB).CombinedOutput(); err != nil {
		t.Fatalf("git init: %s", out)
	}
	ledger := fmt.Sprintf(`{"worktrees":{%q:{"last_access_ms":5},%q:{"last_access_ms":4}}}`, repoA, repoB)
	if err := os.WriteFile(filepath.Join(dir, "ledger.json"), []byte(ledger), 0o600); err != nil {
		t.Fatal(err)
	}
	fake := filepath.Join(dir, "fake-open")
	body := `#!/usr/bin/env bash
set -e
[[ -z "${WEZDECK_RESUME_SESSION_ID:-}${TMUX_PANE:-}${CLAUDE_CODE_SESSION_ID:-}" ]] || { echo "leader env leaked" >&2; exit 4; }
[[ ! -e "$PWD/.fail" ]] || { echo "no checkout today" >&2; exit 3; }
name="${@: -1}"
echo "$3" >>"$PWD/.fake-description"
tmux -S ` + socket + ` new-session -d -s "$name" -x 200 -y 100 "sh -c 'echo ready; exec cat'"
echo "branch_name=dev/$name"
echo "worktree_path=$PWD/.worktrees/$name"
echo "window_id=$(tmux -S ` + socket + ` display-message -p -t "$name" '#{window_id}')"
echo "tmux_socket=` + socket + `"
`
	if err := os.WriteFile(fake, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEZDECK_SESSION_NEW_CMD", fake)
	t.Setenv("WEZDECK_SESSION_GROUPS_FILE", filepath.Join(dir, "state", "groups.json"))
	t.Setenv("HOME", dir)
	t.Setenv("WEZDECK_MEMINFO_PATH", filepath.Join(dir, "meminfo"))
	setMem(t, 40000)
	t.Setenv("MANAGED_AGENT_PROFILE", "codex")
	// the leader's own variables: present, and not to be passed on
	t.Setenv("CLAUDE_CODE_SESSION_ID", "leader-1")
	t.Setenv("WEZDECK_RESUME_SESSION_ID", "leader-1")
	t.Setenv("TMUX_PANE", "%999")
	t.Setenv("TMUX", "/tmp/none,1,1")
	return repoA, repoB, socket
}

func setMem(t *testing.T, mb int) {
	t.Helper()
	if err := os.WriteFile(os.Getenv("WEZDECK_MEMINFO_PATH"), []byte(fmt.Sprintf("MemAvailable: %d kB\n", mb*1024)), 0o600); err != nil {
		t.Fatal(err)
	}
}

func spawnPlanJSON(repoB string) string {
	return fmt.Sprintf(`{"group":"构建与性能","background":"从一个长会话拆出","tasks":[
 {"key":"next","title":"升级 Next","repo":"repo","goal":"升到新版本","done":["构建通过"],"files":["web/src/"],"env":["test"]},
 {"key":"r2","title":"上传并发","repo":%q,"goal":"并发数可配","done":["能改并发"],"env":["test"],"depends_on":["next"]}]}`, repoB)
}

var codePattern = regexp.MustCompile(`--confirm ([0-9a-f]{8})`)

func previewCode(t *testing.T, plan string) (string, string) {
	t.Helper()
	var out bytes.Buffer
	if err := runSessionSpawn([]string{"--plan", "-"}, strings.NewReader(plan), &out); err != nil {
		t.Fatal(err)
	}
	m := codePattern.FindStringSubmatch(out.String())
	if m == nil {
		t.Fatalf("preview has no code:\n%s", out.String())
	}
	return m[1], out.String()
}

func TestSpawnPreviewStartsNothing(t *testing.T) {
	repoA, repoB, _ := spawnFixture(t)
	_, text := previewCode(t, spawnPlanJSON(repoB))
	for _, want := range []string{"构建与性能", "升级 Next", "等待：next", "都要用环境 test"} {
		if !strings.Contains(text, want) {
			t.Fatalf("preview misses %q:\n%s", want, text)
		}
	}
	if _, err := os.Stat(filepath.Join(repoA, ".fake-description")); err == nil {
		t.Fatal("the preview created a checkout")
	}
	if doc, _ := readSpawnGroups(); len(doc.Groups) != 0 {
		t.Fatal("the preview recorded a group")
	}
}

func TestSpawnStartsAGroupAcrossRepositories(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux missing")
	}
	repoA, repoB, socket := spawnFixture(t)
	plan := spawnPlanJSON(repoB)
	code, _ := previewCode(t, plan)

	edited := strings.Replace(plan, "升到新版本", "升到另一个版本", 1)
	if err := runSessionSpawn([]string{"--plan", "-", "--confirm", code}, strings.NewReader(edited), &bytes.Buffer{}); err == nil {
		t.Fatal("an edited plan ran on the old confirmation")
	}

	// the second repository fails first; only that member starts on retry
	fail := filepath.Join(repoB, ".fail")
	os.WriteFile(fail, nil, 0o600)
	if err := runSessionSpawn([]string{"--plan", "-", "--confirm", code}, strings.NewReader(plan), &bytes.Buffer{}); err == nil {
		t.Fatal("a failed member was not reported")
	}
	doc, err := readSpawnGroups()
	if err != nil || len(doc.Groups) != 1 {
		t.Fatalf("groups: %+v, %v", doc, err)
	}
	g := doc.Groups[0]
	if g.Leader.ID != "leader-1" || g.Members[0].Stage != "done" || g.Members[1].Stage != "failed" ||
		!strings.Contains(g.Members[1].Error, "no checkout today") {
		t.Fatalf("group: %+v", g)
	}
	firstTree := g.Members[0].Worktree
	os.Remove(fail)
	if err := runSessionSpawn([]string{"--retry", g.ID}, nil, &bytes.Buffer{}); err != nil {
		t.Fatal(err)
	}
	g, _ = findSpawnGroup(g.ID)
	if g.Members[0].Worktree != firstTree || g.Members[1].Stage != "done" ||
		!strings.HasPrefix(g.Members[1].Worktree, repoB+"/.worktrees/session-") {
		t.Fatalf("retry: %+v", g)
	}
	for _, repo := range []string{repoA, repoB} {
		got, _ := os.ReadFile(filepath.Join(repo, ".fake-description"))
		if string(got) != "构建与性能\n" {
			t.Fatalf("%s: descriptions %q", repo, got)
		}
	}
	name := filepath.Base(g.Members[1].Worktree)
	screen, _ := exec.Command("tmux", "-S", socket, "capture-pane", "-p", "-S", "-200", "-t", name).Output()
	for _, want := range []string{"并发数可配", "依赖 next", "wezdeck session group " + g.ID} {
		if !strings.Contains(string(screen), want) {
			t.Fatalf("handoff misses %q:\n%s", want, screen)
		}
	}

	// the same confirmation never starts the tasks twice (the leader's
	// variables are back, as in a second command of the same session)
	t.Setenv("CLAUDE_CODE_SESSION_ID", "leader-1")
	t.Setenv("MANAGED_AGENT_PROFILE", "codex")
	if err := runSessionSpawn([]string{"--plan", "-", "--confirm", code}, strings.NewReader(plan), &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "already started") {
		t.Fatalf("repeated confirmation: %v", err)
	}
	var out bytes.Buffer
	if err := runSessionGroup([]string{g.ID, "--json"}, &out); err != nil || !json.Valid(out.Bytes()) {
		t.Fatalf("group --json: %v %s", err, out.String())
	}
}

func TestSpawnRefusesBadPlans(t *testing.T) {
	_, repoB, _ := spawnFixture(t)
	good := spawnPlanJSON(repoB)
	for name, change := range map[string][2]string{
		"unknown repo":       {`"repo":"repo"`, `"repo":"nowhere"`},
		"unknown field":      {`"background"`, `"backgruond"`},
		"unknown dependency": {`"depends_on":["next"]`, `"depends_on":["gone"]`},
		"duplicate key":      {`"key":"r2"`, `"key":"next"`},
		"no finish line":     {`"done":["构建通过"]`, `"done":[]`},
		"current elsewhere":  {`"depends_on":["next"]`, `"base":"current"`},
		"cycle":              {`"files":["web/src/"]`, `"depends_on":["r2"]`},
		"handoff too long":   {"升到新版本", strings.Repeat("长", promptMax)},
	} {
		bad := strings.Replace(good, change[0], change[1], 1)
		if bad == good {
			t.Fatalf("%s: the case changes nothing", name)
		}
		if err := runSessionSpawn([]string{"--plan", "-"}, strings.NewReader(bad), &bytes.Buffer{}); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	code, _ := previewCode(t, good)
	setMem(t, 3000)
	if err := runSessionSpawn([]string{"--plan", "-", "--confirm", code}, strings.NewReader(good), &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "memory") {
		t.Fatalf("memory check: %v", err)
	}
	if doc, _ := readSpawnGroups(); len(doc.Groups) != 0 {
		t.Fatal("a refused plan was recorded")
	}
}

func TestSharedPaths(t *testing.T) {
	if got := sharedPaths([]string{"web/src/**", "docs/a.md"}, []string{"./web/src/app.ts", "docs/ab.md"}); len(got) != 1 || got[0] != "web/src/app.ts" {
		t.Fatalf("shared: %v", got)
	}
}
