package main

// `session.restart {id, fresh}` (signed write): the web console's 重启会话
// (fresh=false, the desk's F5: respawn the pane, the agent resumes its
// conversation) and 新开会话 (fresh=true, Ctrl+Shift+n: a blank agent
// process — the only way out of a name Claude keeps carrying across /clear).
// The work is scripts/runtime/session-restart.sh, run against the session's
// own pane on its own tmux server; only that pane is respawned.
//
// A fresh Claude start comes back with the new conversation's id: the script
// marks the old entry cleared_to it, so `session` on the old id answers
// replaced_by and the page follows (useFollowReplacement), as after /clear.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

func restartSession(args json.RawMessage) (any, error) {
	return restartSessionKeeping(args, "")
}

// restartSessionKeeping resumes with keepPermission (auto | full-access) in
// place of the pane's launch record. Unlike the Web's explicit `permission`
// it is no switch: no repo default is saved and the row's status stays.
func restartSessionKeeping(args json.RawMessage, keepPermission string) (any, error) {
	var a struct {
		ID         string `json:"id"`
		Fresh      bool   `json:"fresh"`
		Recover    bool   `json:"recover"`
		Permission string `json:"permission"`
	}
	if json.Unmarshal(args, &a) != nil {
		return nil, errors.New("session.restart: bad arguments")
	}
	a.Permission = strings.TrimSpace(a.Permission)
	if a.Permission != "" && a.Permission != "auto" && a.Permission != "full-access" {
		return nil, errors.New("session.restart: permission must be auto or full-access")
	}
	if a.Permission != "" && (a.Fresh || a.Recover) {
		return nil, errors.New("session.restart: permission change applies to resuming the current conversation")
	}
	if a.Recover {
		if a.Fresh {
			return nil, errors.New("session.restart: recovery requires the original conversation")
		}
		return recoverSession(a.ID)
	}
	e, err := guardSession(a.ID)
	if err != nil {
		return nil, err
	}
	// Anything still outside the transcript belongs to the old process. Do
	// this before both resume and fresh respawns so the restarted pane cannot
	// resurrect an old web send as an active turn.
	dismissSessionOutbox(a.ID, "discarded at process restart")
	agent := sessionAgentFamily(e)
	var repoRoot, profileID string
	if a.Permission != "" {
		_, cwd, _, _, paneProfile, _ := paneState(e)
		if cwd != "" {
			_, repoRoot, _ = gitRepoMeta(cwd)
		}
		profileID = strings.ReplaceAll(strings.TrimSpace(paneProfile), "-", "_")
		if !registeredAgentProfile(profileID) {
			profileID = agent
		}
	}
	cmdPath := os.Getenv("WEZDECK_SESSION_RESTART_CMD")
	if cmdPath == "" {
		cmdPath = filepath.Join(wezrepo.Root(), "scripts", "runtime", "session-restart.sh")
	}
	argv := []string{cmdPath, "--pane", e.TmuxPane}
	if agent != "" {
		argv = append(argv, "--agent", agent)
	}
	if a.Fresh {
		argv = append(argv, "--fresh")
	}
	if a.Permission != "" {
		argv = append(argv, "--permission", a.Permission)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	start := time.Now()
	cmd := exec.CommandContext(ctx, "bash", argv...)
	cmd.Env = attention.ScriptEnv(os.Environ())
	cmd.Env = append(cmd.Env, "WEZDECK_RESTART_SESSION_ID="+a.ID)
	if keepPermission != "" && a.Permission == "" && !a.Fresh {
		cmd.Env = append(cmd.Env, "WEZDECK_RESTART_KEEP_PERMISSION="+keepPermission)
	}
	if e.TmuxSocket != "" {
		// tmux without -S follows $TMUX: the session's own server
		cmd.Env = append(cmd.Env, "TMUX="+e.TmuxSocket+",0,0")
	}
	// respawn-pane only sends SIGHUP; agy ignores it (pane_reap.go)
	replace := beforePaneReplace(e.TmuxSocket, e.TmuxPane, "session_restart", a.ID)
	out, err := cmd.Output()
	result := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(string(out)))
	for sc.Scan() {
		if k, v, ok := strings.Cut(sc.Text(), "="); ok {
			result[k] = v
		}
	}
	hostlog.Logf("session_restart", "id=%s fresh=%t agent=%s permission=%q outcome=%q new=%s ms=%d",
		a.ID, a.Fresh, agent, a.Permission, result["outcome"], result["session_id"], time.Since(start).Milliseconds())
	if err != nil || result["outcome"] != "respawned" {
		msg := result["outcome"]
		if ee, ok := err.(*exec.ExitError); ok && len(ee.Stderr) > 0 {
			msg = strings.TrimSpace(string(ee.Stderr))
		} else if msg == "" && err != nil {
			msg = err.Error()
		}
		return nil, fmt.Errorf("restart failed: %s", strutil.Clip(msg, 200))
	}
	// the new agent runs; a survivor of the old one is logged (pane_reap),
	// not a restart failure
	_ = replace.finish()
	if a.Permission != "" {
		_ = setChatPermission(a.ID, a.Permission)
		if repoRoot != "" && profileID != "" {
			if err := setAgentRepoPermission(profileID, repoRoot, a.Permission); err != nil {
				hostlog.Logf("session_restart", "id=%s agent=%s repo=%q permission=%q repo_save_err=%q",
					a.ID, profileID, repoRoot, a.Permission, hostlog.ErrText(err))
			}
		}
	}
	reply := map[string]any{"v": 1, "ok": true, "id": a.ID, "fresh": a.Fresh}
	if a.Permission != "" {
		reply["permission"] = a.Permission
	}
	if id := result["session_id"]; id != "" {
		reply["session_id"] = id
	}
	return reply, nil
}
