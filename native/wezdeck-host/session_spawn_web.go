package main

// Session groups on the web (docs/session-groups.md): a preview is kept as a
// proposal the leading session's page shows as a card, and the list ties
// every member's row to its group by the group's own id, whatever repository
// it runs in. `session.spawn` starts or passes on a proposal, and retries or
// removes a member that did not start.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const (
	spawnProposalTTL   = 7 * 24 * time.Hour
	spawnProposalsKept = 20
	// no launch takes this long: the process that ran it is gone
	spawnStartStall = 10 * time.Minute
	// a started agent registers within seconds; until then it is still starting
	spawnRegisterWait = time.Minute
)

type spawnProposal struct {
	Code      string         `json:"code"`
	CreatedAt int64          `json:"created_at"`
	Leader    spawnLeader    `json:"leader"`
	Plan      spawnPlan      `json:"plan"`
	Warnings  []spawnWarning `json:"warnings"`
}

func (doc *spawnGroupFile) dropProposals(drop func(p spawnProposal) bool) int {
	kept := []spawnProposal{}
	for _, p := range doc.Proposals {
		if !drop(p) {
			kept = append(kept, p)
		}
	}
	n := len(doc.Proposals) - len(kept)
	doc.Proposals = kept
	return n
}

// saveSpawnProposal keeps the newest preview of a session; an older one is
// what the agent has just revised. Outside a session there is no page for it.
func saveSpawnProposal(plan spawnPlan, leader spawnLeader, code string) error {
	if leader.ID == "" {
		return nil
	}
	p := spawnProposal{Code: code, CreatedAt: time.Now().UnixMilli(), Leader: leader, Plan: plan, Warnings: spawnWarnings(plan, leader)}
	return changeSpawnGroups(func(doc *spawnGroupFile) error {
		doc.dropProposals(func(old spawnProposal) bool {
			return old.Leader.ID == leader.ID || time.Since(time.UnixMilli(old.CreatedAt)) > spawnProposalTTL
		})
		for _, g := range doc.Groups {
			if g.Code == code {
				return nil // already started
			}
		}
		doc.Proposals = append(doc.Proposals, p)
		if n := len(doc.Proposals) - spawnProposalsKept; n > 0 {
			doc.Proposals = doc.Proposals[n:]
		}
		return nil
	})
}

var spawnListCache struct {
	sync.Mutex
	path  string
	mtime time.Time
	size  int64
	doc   spawnGroupFile
}

// listedSpawnGroups: the record as last written, parsed once per change (the
// list polls every second or two). Read only: the slices are shared.
func listedSpawnGroups() spawnGroupFile {
	path := spawnGroupsPath()
	info, err := os.Stat(path)
	if err != nil {
		return spawnGroupFile{}
	}
	c := &spawnListCache
	c.Lock()
	defer c.Unlock()
	if c.path == path && c.mtime.Equal(info.ModTime()) && c.size == info.Size() {
		return c.doc
	}
	doc, err := readSpawnGroups()
	if err != nil {
		hostlog.Logf("session_spawn", "action=list outcome=failed err=%q", hostlog.ErrText(err))
		doc = spawnGroupFile{} // kept too: one log row per broken file, not per poll
	}
	c.path, c.mtime, c.size, c.doc = path, info.ModTime(), info.Size(), doc
	return doc
}

// spawnPendingMember: a member with no session in the list yet.
type spawnPendingMember struct {
	Key       string   `json:"key"`
	Title     string   `json:"title"`
	RepoLabel string   `json:"repo_label"`
	Agent     string   `json:"agent"`
	Stage     string   `json:"stage"` // planned | starting | failed | stalled
	Error     string   `json:"error,omitempty"`
	Job       string   `json:"job,omitempty"`
	DependsOn []string `json:"depends_on,omitempty"`
}

type spawnListGroup struct {
	ID        string               `json:"id"`
	Name      string               `json:"name"`
	CreatedAt int64                `json:"created_at"`
	Pending   []spawnPendingMember `json:"pending"`
}

type spawnListTask struct {
	spawnTask
	RepoLabel string `json:"repo_label"`
	// CanCurrent: it may start from the leading session's commit
	CanCurrent bool `json:"can_current,omitempty"`
}

type spawnListProposal struct {
	Code      string          `json:"code"`
	SessionID string          `json:"session_id"`
	CreatedAt int64           `json:"created_at"`
	Group     string          `json:"group"`
	Tasks     []spawnListTask `json:"tasks"`
	Warnings  []spawnWarning  `json:"warnings"`
}

// spawnListState marks each card with its group and returns what no card
// shows: members that have not started, and the proposals of listed sessions.
func spawnListState(cards []sessionCard, store *sessionStore) ([]spawnListGroup, []spawnListProposal) {
	doc := listedSpawnGroups()
	groups, proposals := []spawnListGroup{}, []spawnListProposal{}
	// a later /new moves the row to another chat of the same session
	runs := func(c sessionCard, id string) bool {
		return id != "" && (c.ID == id || (c.WDSession != "" && (c.WDSession == id || (store != nil && store.ByAgent[id] == c.WDSession))))
	}
	for _, g := range doc.Groups {
		out := spawnListGroup{ID: g.ID, Name: g.Name, CreatedAt: g.CreatedAt}
		for i, m := range g.Members {
			listed := false
			for k := range cards {
				c := &cards[k]
				if runs(*c, m.SessionID) || (m.Worktree != "" && c.Worktree == m.Worktree) {
					c.SpawnGroup, c.SpawnOrder = g.ID, i+1
					listed = true
				}
			}
			if stage := pendingSpawnStage(m, time.Now()); stage != "" && !listed {
				out.Pending = append(out.Pending, spawnPendingMember{Key: m.Key, Title: m.Title, RepoLabel: repoLabelFor(m.Repo),
					Agent: m.Agent, Stage: stage, Error: m.Error, Job: m.Job, DependsOn: m.DependsOn})
			}
		}
		// groups run oldest first: the leader of a newer group, split from
		// a member of an older one, belongs to the newer row
		for k := range cards {
			c := &cards[k]
			if c.SpawnGroup != g.ID && runs(*c, g.Leader.ID) && c.Worktree == g.Leader.Worktree && c.Worktree != c.RepoRoot &&
				(g.Leader.Joined || c.WorktreeDescription == g.Name) {
				c.SpawnGroup, c.SpawnOrder = g.ID, 0
			}
		}
		if len(out.Pending) > 0 {
			groups = append(groups, out)
		}
	}
	for _, p := range doc.Proposals {
		if time.Since(time.UnixMilli(p.CreatedAt)) > spawnProposalTTL {
			continue
		}
		for _, c := range cards {
			if !runs(c, p.Leader.ID) {
				continue
			}
			out := spawnListProposal{Code: p.Code, SessionID: c.ID, CreatedAt: p.CreatedAt, Group: p.Plan.Group, Warnings: p.Warnings}
			for _, t := range p.Plan.Tasks {
				out.Tasks = append(out.Tasks, spawnListTask{t, repoLabelFor(t.Repo), t.Repo == p.Leader.Repo})
			}
			proposals = append(proposals, out)
			break
		}
	}
	return groups, proposals
}

// pendingSpawnStage: how a member without a session reads, "" when there is
// nothing to show (it ran and was archived, or was removed).
func pendingSpawnStage(m spawnMember, now time.Time) string {
	age := now.Sub(time.UnixMilli(m.StageAt))
	if age > spawnProposalTTL {
		return ""
	}
	switch m.Stage {
	case "failed":
		return "failed"
	case "planned", "starting":
		if age > spawnStartStall {
			// waiting for a trust answer takes as long as you do
			if s := jobSnapshot(m.Job).Stage; m.Job == "" || s == "failed" || s == "done" {
				return "stalled"
			}
		}
		return m.Stage
	case "done":
		if age < spawnRegisterWait {
			return "starting"
		}
	}
	return ""
}

type spawnEdit struct {
	Key   string `json:"key"`
	Title string `json:"title"`
	Goal  string `json:"goal"`
	Base  string `json:"base"`
	Agent string `json:"agent"`
}

// writeSessionSpawn: `session.spawn` {op: start, code, tasks} |
// {op: dismiss, code} | {op: retry | drop, group, member}.
func writeSessionSpawn(args json.RawMessage) (any, error) {
	var in struct {
		Op     string      `json:"op"`
		Code   string      `json:"code"`
		Tasks  []spawnEdit `json:"tasks"`
		Group  string      `json:"group"`
		Member string      `json:"member"`
	}
	if json.Unmarshal(args, &in) != nil {
		return nil, errors.New("session.spawn: bad arguments")
	}
	var result map[string]any
	var err error
	switch in.Op {
	case "start":
		result, err = startSpawnProposal(in.Code, in.Tasks)
	case "dismiss":
		err = changeSpawnGroups(func(doc *spawnGroupFile) error {
			if doc.dropProposals(func(p spawnProposal) bool { return p.Code == in.Code }) == 0 {
				return errors.New("session.spawn: the proposal is no longer open")
			}
			return nil
		})
	case "retry", "drop":
		err = changeSpawnMember(in.Op, in.Group, in.Member)
	default:
		return nil, errors.New("session.spawn: unknown op")
	}
	hostlog.Logf("session_spawn", "action=web_%s code=%q group=%q member=%q tasks=%d ok=%t err=%q",
		in.Op, in.Code, in.Group, in.Member, len(in.Tasks), err == nil, hostlog.ErrText(err))
	if err != nil {
		return nil, err
	}
	if result == nil {
		result = map[string]any{}
	}
	result["ok"] = true
	return result, nil
}

// startSpawnProposal starts the tasks the user left ticked, as edited. The
// rest of each task (context, decisions, files, done) is the agent's.
func startSpawnProposal(code string, edits []spawnEdit) (map[string]any, error) {
	doc, err := readSpawnGroups()
	if err != nil {
		return nil, err
	}
	var found *spawnProposal
	for i := range doc.Proposals {
		if code != "" && doc.Proposals[i].Code == code {
			found = &doc.Proposals[i]
		}
	}
	if found == nil {
		return nil, errors.New("session.spawn: the proposal is no longer open")
	}
	byKey := map[string]spawnEdit{}
	for _, e := range edits {
		byKey[e.Key] = e
	}
	plan := found.Plan
	plan.Tasks = nil
	for _, t := range found.Plan.Tasks {
		if e, ok := byKey[t.Key]; ok {
			t.Title, t.Goal, t.Base, t.Agent = e.Title, e.Goal, e.Base, e.Agent
			plan.Tasks = append(plan.Tasks, t)
		}
	}
	if len(plan.Tasks) != len(byKey) {
		return nil, errors.New("session.spawn: the proposal has no such task")
	}
	leader := found.Leader
	if _, repo, tree, err := sessionGroupTarget(sessionCLIChat(leader.ID)); err == nil && tree == leader.Worktree {
		leader.ID, leader.Repo, leader.live = sessionCLIChat(leader.ID), repo, true
	}
	if err := normalizeSpawnPlan(&plan, leader, knownRepos()); err != nil {
		return nil, err
	}
	if err := checkSpawnMemory(len(plan.Tasks)); err != nil {
		return nil, err
	}
	g, err := recordSpawnGroup(plan, leader, code)
	if err != nil {
		return nil, err
	}
	launchInBackground(g, "")
	return map[string]any{"group": g.ID}, nil
}

func changeSpawnMember(op, group, member string) error {
	g, err := findSpawnGroup(group)
	if err != nil {
		return err
	}
	for i, m := range g.Members {
		if m.Key != member {
			continue
		}
		stage := pendingSpawnStage(m, time.Now())
		if op == "retry" {
			if stage != "failed" {
				return errors.New("session.spawn: only a failed member starts again")
			}
			if err := checkSpawnMemory(1); err != nil {
				return err
			}
			launchInBackground(g, member)
			return nil
		}
		dropped := false
		err := updateSpawnMember(&g, i, func(m *spawnMember) bool {
			if stage := pendingSpawnStage(*m, time.Now()); stage == "failed" || stage == "stalled" {
				m.setStage("dropped")
				dropped = true
			}
			return dropped
		})
		if err == nil && !dropped {
			err = errors.New("session.spawn: this member is starting or running")
		}
		return err
	}
	return fmt.Errorf("session.spawn: no member %q in this group", member)
}

// launchInBackground: the relay service outlives the request; failures are in
// the record, where the list shows them.
func launchInBackground(g spawnGroup, only string) {
	go func() { _ = launchSpawnGroup(io.Discard, &g, only) }()
}
