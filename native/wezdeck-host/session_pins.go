package main

// Pins live on WezDeck sessions (session_store.go); session-pins.json is
// read once by the legacy import and kept for a rollback.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func sessionPinsPath() string {
	if path := os.Getenv("WEZDECK_SESSION_PINS"); path != "" {
		return path
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezdeck", "session-pins.json")
}

func readSessionPins(path string) (map[string]int64, error) {
	body, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]int64{}, nil
	}
	if err != nil {
		return nil, err
	}
	var pins map[string]int64
	if json.Unmarshal(body, &pins) != nil || pins == nil {
		return nil, errors.New("invalid session pins")
	}
	return pins, nil
}

func writeSessionPin(args json.RawMessage) (any, error) {
	var input struct {
		ID     string `json:"id"`
		Pinned *bool  `json:"pinned"`
	}
	if json.Unmarshal(args, &input) != nil || input.Pinned == nil || !attention.SessionIDPattern.MatchString(input.ID) {
		return nil, errors.New("session.pin: bad arguments")
	}
	list, err := listSessionsFor(true)
	if err != nil {
		return nil, err
	}
	for _, card := range list.(map[string]any)["sessions"].([]sessionCard) {
		if card.ID == input.ID && card.TicketID == "" {
			at, err := setSessionPin(input.ID, *input.Pinned)
			return map[string]any{"ok": err == nil, "id": input.ID, "pinned_at": at}, err
		}
	}
	return nil, errors.New("session.pin: session is no longer in the list")
}

// setSessionPin pins or unpins the session holding chat id. An unpin keeps
// the history marker so an archived session stays in the regular list.
func setSessionPin(id string, pinned bool) (int64, error) {
	var at int64
	_, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		ws := sessionForAgent(s, id, now)
		at = ws.PinnedAt
		switch {
		case pinned && ws.PinnedAt == 0:
			ws.PinnedAt, at = now, now
		case !pinned && ws.PinnedAt != 0:
			ws.PinnedAt, at = 0, 0
		default:
			if ws.Kept {
				return false
			}
		}
		ws.Kept = true
		return true
	})
	if err == nil {
		hostlog.Logf("session_pin", "outcome=updated id=%s pinned=%t", id, pinned)
	}
	return at, err
}
