package main

// session-pins.json, read once by the legacy import (session_store.go) and
// kept for a rollback. Pinning itself was removed on 2026-12-03: a pin saved
// before that only keeps its session listed, like the Kept marker.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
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
