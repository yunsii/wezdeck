package main

import (
	"encoding/json"
	"errors"
)

// Resolve only the tmux address. Starting a Windows terminal remains a host action.
func sessionFocusTarget(payload json.RawMessage) (any, error) {
	var request struct {
		SessionID  string `json:"session_id"`
		Recent     bool   `json:"recent"`
		ArchivedTS int64  `json:"archived_ts"`
	}
	if json.Unmarshal(payload, &request) != nil || request.SessionID == "" {
		return nil, errors.New("session focus target is invalid")
	}
	active, recent, err := readAttentionDoc()
	if err != nil {
		return nil, err
	}
	var entry attentionEntry
	if request.Recent {
		found := false
		for _, row := range recent {
			if row.SessionID == request.SessionID && (request.ArchivedTS == 0 || row.ArchivedTS == request.ArchivedTS) {
				entry, found = row.attentionEntry, true
				break
			}
		}
		if !found {
			return nil, errors.New("agent session was not found")
		}
	} else {
		var found bool
		entry, found = active[request.SessionID]
		if !found {
			return nil, errors.New("agent session was not found")
		}
	}
	if entry.TmuxPane == "" {
		return nil, errors.New("agent session has no tmux pane")
	}
	return map[string]any{"tmux_pane": entry.TmuxPane, "tmux_socket": entry.TmuxSocket}, nil
}
