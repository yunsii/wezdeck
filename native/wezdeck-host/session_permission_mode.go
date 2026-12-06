package main

import (
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

func parseTranscriptTimeMS(ts string) int64 {
	if ts == "" {
		return 0
	}
	parsed, err := time.Parse(time.RFC3339Nano, ts)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339, ts)
		if err != nil {
			return 0
		}
	}
	return parsed.UnixMilli()
}

// setChatPermission records an explicit in-session permission switch so future
// resumes keep the newly chosen mode and live mode display reflects the switch
// immediately before the next transcript turn lands.
func setChatPermission(agentID, permission string) error {
	if agentID == "" || (permission != "auto" && permission != "full-access") {
		return nil
	}
	_, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		ws := s.Sessions[s.ByAgent[agentID]]
		if ws == nil {
			return false
		}
		c := ws.chat(agentID)
		if c == nil {
			return false
		}
		c.Permission = permission
		c.PermissionAt = now
		hostlog.Logf("session_bind", "outcome=permission_updated chat=%s permission=%s", agentID, permission)
		return true
	})
	return err
}

func sessionChatPermission(agentID string) (string, int64) {
	if agentID == "" {
		return "", 0
	}
	s := currentSessionStore()
	ws := s.Sessions[s.ByAgent[agentID]]
	if ws == nil {
		return "", 0
	}
	c := ws.chat(agentID)
	if c == nil {
		return "", 0
	}
	return c.Permission, c.PermissionAt
}

// resolveSessionMode computes the execution/permission mode shown in the web
// status bar and session metadata. Explicit in-session switches (chatPermAt)
// and live pane permission options bridge the window until the next transcript
// turn records a mode, while live Agy `--dangerously-skip-permissions` always
// surfaces as full-access.
func resolveSessionMode(e attention.Entry, agent string, paneAlive bool, panePermission string, t *transcript) string {
	chatPerm, chatPermAt := sessionChatPermission(e.SessionID)
	livePerm := ""
	if paneAlive {
		if panePermission == "auto" || panePermission == "full-access" {
			livePerm = panePermission
		} else if chatPermAt > 0 && (chatPerm == "auto" || chatPerm == "full-access") {
			livePerm = chatPerm
		}
	}
	if agent == "agy" {
		return resolveAgyModeWithHint(e, t, livePerm, chatPermAt)
	}
	var trMode string
	var trModeAt int64
	if t != nil {
		trMode, trModeAt = t.mode, t.modeAt
	}
	if livePerm != "" && (trMode == "" || (chatPermAt > 0 && trModeAt <= chatPermAt)) {
		return livePerm
	}
	if trMode != "" {
		return trMode
	}
	return livePerm
}
