package main

import (
	"encoding/json"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

// callWithSession runs an RPC handler on args naming a session, resolved to
// its current chat. A /new, restart or pending → real id can move the pane
// to its next chat before a list poll binds it; the handler then finds the
// recorded chat gone. Bind the pane's live chat and retry once.
// A detail of the recorded chat can also answer replaced_by: the pane moved
// on, the page must not leave its session URL for the agent id.
func callWithSession(args json.RawMessage, call func(json.RawMessage) (any, error)) (any, error) {
	resolved := resolveWDSessionArgs(args)
	res, err := call(resolved)
	next := replacedByOf(res)
	if (err == nil || !staleChatError(err)) && next == "" {
		logOtherChat(args, resolved, res)
		return res, err
	}
	sid := sessionIDInArgs(args)
	if sid == "" {
		return res, err
	}
	if next != "" {
		if !bindReplacement(sid, next) {
			hostlog.Logf("session_detail", "outcome=replacement_unbound session=%s chat=%s replaced_by=%s",
				sid, rawIDInArgs(resolved), next)
			return res, err
		}
	} else if !rebindSessionFromPane(sid) {
		// A list poll can bind the session's next chat while this call runs
		// (resolved to the previous one, then "not found"): nothing is left
		// to rebind, but the store has moved on — retry on the chat it names
		// now. Before this the stale error reached the page, which kept the
		// old chat for ~20 s of retries (session-restart cdp, 2026-12-01).
		again := resolveWDSessionArgs(args)
		if rawIDInArgs(again) == rawIDInArgs(resolved) {
			hostlog.Logf("session_detail", "outcome=stale_unbound session=%s chat=%s err=%q",
				sid, rawIDInArgs(resolved), err.Error())
			return res, err
		}
		hostlog.Logf("session_detail", "outcome=raced session=%s chat=%s now=%s",
			sid, rawIDInArgs(resolved), rawIDInArgs(again))
	}
	resolved = resolveWDSessionArgs(args)
	res, err = call(resolved)
	logOtherChat(args, resolved, res)
	return res, err
}

// logOtherChat: a detail asked for the session's current chat but answered
// another one (the page then shows that chat). Rare by design; each row says
// which chat the store resolved and which one the reply named.
func logOtherChat(args, resolved json.RawMessage, res any) {
	m, ok := res.(map[string]any)
	if !ok {
		return
	}
	answered, _ := m["id"].(string)
	asked := rawIDInArgs(resolved)
	if answered == "" || asked == "" || answered == asked {
		return
	}
	hostlog.Logf("session_detail", "outcome=other_chat session=%s chat=%s answered=%s",
		sessionIDInArgs(args), asked, answered)
}

func replacedByOf(res any) string {
	if m, ok := res.(map[string]any); ok {
		if next, ok := m["replaced_by"].(string); ok {
			return next
		}
	}
	return ""
}

// bindReplacement appends the chat that replaced the session's current one.
func bindReplacement(sid, next string) bool {
	s := currentSessionStore()
	ws := s.Sessions[sid]
	if ws == nil || ws.current() == nil || ws.current().AgentID == next {
		return false
	}
	if other := s.ByAgent[next]; other != "" && other != sid {
		return false
	}
	bindLiveChats([]chatObservation{{AgentID: next, Prev: ws.current().AgentID, Pane: ws.Pane}})
	hostlog.Logf("session_bind", "outcome=refreshed session=%s chat=%s reason=replaced_by", sid, next)
	return true
}

// rawIDInArgs: the id field as sent (a chat id after resolveWDSessionArgs).
func rawIDInArgs(args json.RawMessage) string {
	var m struct {
		ID string `json:"id"`
	}
	if len(args) == 0 || args[0] != '{' || json.Unmarshal(args, &m) != nil {
		return ""
	}
	return m.ID
}
