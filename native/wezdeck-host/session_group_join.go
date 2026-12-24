package main

// 在此组新建会话 in another repository. The branch description that makes a
// group inside one repository does not reach another one, so the group gets
// its record (session_spawn_store.go): the one it already has, else a new one
// that starts with the source session. The checkout is cut from the chosen
// repository's latest mainline — the source's commit means nothing there.

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

// spawnGroupOf: the index of the recorded group the session list shows this
// checkout in (spawnListState, and takeSpawnGroups on the web for a checkout
// that only shares a member's name); -1 when it is in none.
func spawnGroupOf(doc *spawnGroupFile, id, repo, tree, name string) int {
	store, _, _ := readSessionStore(sessionStorePath())
	same := func(other string) bool { // a later /new keeps the session, not the chat id
		return other != "" && (other == id || (store != nil && store.ByAgent[id] != "" && store.ByAgent[other] == store.ByAgent[id]))
	}
	for i := len(doc.Groups) - 1; i >= 0; i-- {
		g := doc.Groups[i]
		if g.Leader.Joined && ((g.Leader.Worktree == tree && same(g.Leader.ID)) || (g.Leader.Repo == repo && name != "" && g.Name == name)) {
			return i
		}
		for _, m := range g.Members {
			if same(m.SessionID) || (m.Worktree != "" && m.Worktree == tree) ||
				(name != "" && m.Repo == repo && m.Branch != "" && checkoutDescription(repo, m.Worktree, m.Branch) == name) {
				return i
			}
		}
	}
	return -1
}

// startSessionInGroupRepo starts the session in repo and records it as a
// member of the anchor's group.
func startSessionInGroupRepo(anchorID, anchorRepo, anchorTree, repo, groupName, agent, prompt string, attachments []string) (any, error) {
	own := anchorGroupName(anchorRepo, anchorTree, groupName)
	// a description may be longer than a group name
	name := strutil.Clip(firstNonEmpty(own, repoLabelFor(anchorRepo)), subjectMax-1)
	args, err := json.Marshal(map[string]any{"repo": repo, "new_group": true, "group_name": name,
		"agent_profile": agent, "prompt": prompt, "attachments": attachments})
	if err != nil {
		return nil, err
	}
	res, err := startNewSession(args)
	if err != nil {
		return nil, err
	}
	job, _ := res.(map[string]any)["job"].(string)
	nameAnchorGroup(anchorRepo, anchorTree, name)
	started := jobSnapshot(job)
	title, _, _ := strings.Cut(prompt, "\n")
	member := spawnMember{
		Key: "web-" + newDiagID()[:8], Title: firstNonEmpty(strutil.Clip(title, subjectMax), name), Repo: repo,
		Agent: started.AgentProfile, Base: spawnBaseOrigin, Job: job, Prompt: started.Prompt,
	}
	member.setStage("starting")
	var group spawnGroup
	err = changeSpawnGroups(func(doc *spawnGroupFile) error {
		i := spawnGroupOf(doc, anchorID, anchorRepo, anchorTree, own)
		if i < 0 {
			source := spawnMember{Key: "source", Title: name, Repo: anchorRepo, Stage: "done", SessionID: anchorID}
			if anchorTree != anchorRepo { // whoever opens the main checkout next is not in the group
				source.Worktree = anchorTree
				out, _ := exec.Command("git", "-C", anchorTree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
				source.Branch = strings.TrimSpace(string(out))
			}
			id := "g-" + newDiagID()[:8]
			doc.Groups = append(doc.Groups, spawnGroup{ID: id, Name: name, Code: id, CreatedAt: time.Now().UnixMilli(),
				Members: []spawnMember{source}})
			i = len(doc.Groups) - 1
		}
		g := &doc.Groups[i]
		for k := range g.Members { // sent again after a failure: one row, not two
			if m := &g.Members[k]; m.Stage == "failed" && m.Repo == repo && m.Prompt == member.Prompt {
				m.setStage("dropped")
			}
		}
		g.Members = append(g.Members, member)
		group = *g
		return nil
	})
	hostlog.Logf("session_group_join", "job=%s group=%q anchor=%q from=%q repo=%q members=%d ok=%t err=%q",
		job, group.ID, anchorID, anchorRepo, repo, len(group.Members), err == nil, hostlog.ErrText(err))
	if err != nil {
		// the session is on its way; it only misses its place in the group
		setJob(job, func(j *newSessionJob) { j.Warning = fmt.Sprintf("not added to the group: %s", err) })
		return res, nil
	}
	setJob(job, func(j *newSessionJob) { j.SpawnGroup, j.AnchorID, j.Mode = group.ID, anchorID, "group" })
	go followSpawnMember(&group, len(group.Members)-1, job)
	return res, nil
}

// followSpawnMember writes where the member runs as soon as it has a
// checkout — the list ties the session to its group by it — then how it ended.
func followSpawnMember(g *spawnGroup, i int, job string) {
	waitJobCheckout(job)
	err := updateSpawnMember(g, i, func(m *spawnMember) bool {
		m.place(jobSnapshot(job), g.Leader)
		return true
	})
	for err == nil {
		if j := jobSnapshot(job); j.Stage == "done" || j.Stage == "failed" {
			err = updateSpawnMember(g, i, func(m *spawnMember) bool { m.settle(j, g.Leader); return true })
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		hostlog.Logf("session_group_join", "job=%s group=%q outcome=record_failed err=%q", job, g.ID, hostlog.ErrText(err))
	}
}

// waitJobCheckout returns once the job knows its checkout (or has ended).
func waitJobCheckout(job string) {
	for {
		if s := jobSnapshot(job).Stage; s != "creating" && s != "worktree" {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}
