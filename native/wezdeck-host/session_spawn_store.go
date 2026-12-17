package main

// session-groups.json: which sessions one split started. The branch
// description still paints the group in the list, but it is a name inside one
// repository; this record is what ties members across repositories together
// and keeps who leads them.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

const spawnGroupsKept = 100

type spawnMember struct {
	Key       string   `json:"key"`
	Title     string   `json:"title"`
	Repo      string   `json:"repo"`
	Agent     string   `json:"agent"`
	Base      string   `json:"base"`
	DependsOn []string `json:"depends_on,omitempty"`
	Env       []string `json:"env,omitempty"`
	// Stage: planned | starting | done (the session runs) | failed | dropped
	// (taken off the group on the web without having started).
	// A group left at starting lost its command mid-launch: the session may
	// exist, so a retry skips it rather than start a second one.
	Stage     string `json:"stage"`
	StageAt   int64  `json:"stage_at,omitempty"`
	Job       string `json:"job,omitempty"` // the launching process's session.new job
	Error     string `json:"error,omitempty"`
	SessionID string `json:"session_id,omitempty"`
	Worktree  string `json:"worktree,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Prompt    string `json:"prompt"`
}

func (m *spawnMember) setStage(stage string) {
	m.Stage, m.StageAt = stage, time.Now().UnixMilli()
}

// place notes where the member runs, once its job knows.
func (m *spawnMember) place(j newSessionJob, leader spawnLeader) {
	if m.Base == spawnBaseOrigin || j.Worktree != leader.Worktree {
		m.Worktree = j.Worktree
	}
	m.Branch = j.Branch
	if m.Branch == "" && m.Worktree != "" { // the grouped start reports no branch
		out, _ := exec.Command("git", "-C", m.Worktree, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
		m.Branch = strings.TrimSpace(string(out))
	}
}

// settle notes how the member's job ended.
func (m *spawnMember) settle(j newSessionJob, leader spawnLeader) {
	m.setStage(j.Stage)
	m.Error, m.SessionID = j.Error, j.SessionID
	m.place(j, leader)
}

type spawnGroup struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Code      string        `json:"code"`
	CreatedAt int64         `json:"created_at"`
	Leader    spawnLeader   `json:"leader"`
	Members   []spawnMember `json:"members"`
}

type spawnGroupFile struct {
	Version int          `json:"version"`
	Groups  []spawnGroup `json:"groups"` // oldest first
	// Proposals: previews still waiting for the user (session_spawn_web.go)
	Proposals []spawnProposal `json:"proposals,omitempty"`
}

func spawnGroupsPath() string {
	if path := os.Getenv("WEZDECK_SESSION_GROUPS_FILE"); path != "" {
		return path
	}
	return filepath.Join(filepath.Dir(sessionRelaysPath()), "session-groups.json")
}

func readSpawnGroups() (spawnGroupFile, error) {
	doc := spawnGroupFile{Version: 1}
	body, err := os.ReadFile(spawnGroupsPath())
	if errors.Is(err, os.ErrNotExist) {
		return doc, nil
	}
	if err != nil {
		return doc, err
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		return doc, fmt.Errorf("session group state is invalid: %w", err)
	}
	return doc, nil
}

func changeSpawnGroups(change func(doc *spawnGroupFile) error) error {
	path := spawnGroupsPath()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	doc, err := readSpawnGroups()
	if err != nil {
		return err
	}
	if err := change(&doc); err != nil {
		return err
	}
	body, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".session-groups-*.tmp") // 0600
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(body)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// addSpawnGroup refuses the same confirmation twice: a repeated command must
// not start the same tasks again.
func addSpawnGroup(g spawnGroup) error {
	return changeSpawnGroups(func(doc *spawnGroupFile) error {
		for _, old := range doc.Groups {
			if old.Code == g.Code {
				return fmt.Errorf("this plan already started group %s; see: wezdeck session group %s", old.ID, old.ID)
			}
		}
		doc.dropProposals(func(p spawnProposal) bool { return p.Code == g.Code })
		doc.Groups = append(doc.Groups, g)
		if n := len(doc.Groups) - spawnGroupsKept; n > 0 {
			doc.Groups = doc.Groups[n:]
		}
		return nil
	})
}

// updateSpawnMember changes one member as it is stored now and brings the
// caller's copy up to date; change returns false to leave it alone.
func updateSpawnMember(g *spawnGroup, i int, change func(m *spawnMember) bool) error {
	return changeSpawnGroups(func(doc *spawnGroupFile) error {
		for k := range doc.Groups {
			if doc.Groups[k].ID == g.ID && i < len(doc.Groups[k].Members) {
				change(&doc.Groups[k].Members[i])
				g.Members[i] = doc.Groups[k].Members[i]
				return nil
			}
		}
		return fmt.Errorf("session group %s is gone", g.ID)
	})
}

func findSpawnGroup(id string) (spawnGroup, error) {
	doc, err := readSpawnGroups()
	if err != nil {
		return spawnGroup{}, err
	}
	for _, g := range doc.Groups {
		if g.ID == id {
			return g, nil
		}
	}
	return spawnGroup{}, fmt.Errorf("unknown session group %q", id)
}

// spawnMemberStates: each member's row as the session list has it, by the id
// the member started with (a later /new moves the row to another chat id).
func spawnMemberStates(g spawnGroup) map[string]sessionCard {
	out := map[string]sessionCard{}
	res, err := listSessionsFor(true)
	if err != nil {
		return out
	}
	reply, _ := res.(map[string]any)
	cards, _ := reply["sessions"].([]sessionCard)
	for _, m := range g.Members {
		for _, c := range cards {
			if (m.SessionID != "" && (c.ID == m.SessionID || c.ID == sessionCLIChat(m.SessionID))) ||
				(m.Worktree != "" && c.Worktree == m.Worktree) {
				out[m.Key] = c
				break
			}
		}
	}
	return out
}

var spawnStatusText = map[string]string{
	"running": "进行中", "waiting": "等你确认", "done": "本轮已结束", "idle": "空闲",
}

func printSpawnGroup(w io.Writer, g spawnGroup, states map[string]sessionCard) {
	fmt.Fprintf(w, "会话组「%s」 %s\n", g.Name, g.ID)
	for _, m := range g.Members {
		status := "已启动"
		switch m.Stage {
		case "planned":
			status = "未启动"
		case "starting":
			status = "启动中断或仍在启动"
		case "failed":
			status = "启动失败：" + m.Error
		case "dropped":
			status = "没有启动，已从组里移除"
		default:
			if states != nil {
				card, listed := states[m.Key]
				status = "已归档或不在列表中"
				if listed {
					status = firstNonEmpty(spawnStatusText[card.Status], card.Status)
				}
			}
		}
		fmt.Fprintf(w, "- %s %s（%s）：%s\n", m.Key, m.Title, repoLabelFor(m.Repo), status)
		if m.SessionID != "" {
			fmt.Fprintf(w, "  session %s\n", m.SessionID)
		}
		if m.Worktree != "" {
			fmt.Fprintf(w, "  %s\n", m.Worktree)
		}
		if len(m.DependsOn) > 0 {
			fmt.Fprintf(w, "  等待 %s\n", strings.Join(m.DependsOn, "、"))
		}
		if card, ok := states[m.Key]; ok && card.Activity != nil && card.Activity.Text != "" {
			fmt.Fprintf(w, "  正在：%s\n", strutil.Clip(strings.Join(strings.Fields(card.Activity.Text), " "), 160))
		}
	}
}

func runSessionGroup(args []string, w io.Writer) error {
	asJSON := len(args) > 0 && args[len(args)-1] == "--json"
	if asJSON {
		args = args[:len(args)-1]
	}
	if len(args) > 1 {
		return errors.New("usage: wezdeck session group [GROUP_ID] [--json]")
	}
	if len(args) == 0 {
		doc, err := readSpawnGroups()
		if err != nil {
			return err
		}
		if asJSON {
			return json.NewEncoder(w).Encode(doc.Groups)
		}
		for i := len(doc.Groups) - 1; i >= 0; i-- {
			g := doc.Groups[i]
			fmt.Fprintf(w, "%s  %s  %d 个会话  %s\n", g.ID, time.UnixMilli(g.CreatedAt).Format("01-02 15:04"), len(g.Members), g.Name)
		}
		return nil
	}
	g, err := findSpawnGroup(args[0])
	if err != nil {
		return err
	}
	states := spawnMemberStates(g)
	if asJSON {
		return json.NewEncoder(w).Encode(map[string]any{"group": g, "sessions": states})
	}
	printSpawnGroup(w, g, states)
	return nil
}
