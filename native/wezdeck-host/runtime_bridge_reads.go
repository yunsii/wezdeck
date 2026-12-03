package main

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

func sessionAttentionSnapshot() (any, error) {
	data, err := os.ReadFile(attention.File())
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]any{"available": false, "entries": map[string]any{}, "recent": []any{}}, nil
		}
		return nil, err
	}
	var doc struct {
		Entries json.RawMessage `json:"entries"`
		Recent  json.RawMessage `json:"recent"`
	}
	if json.Unmarshal(data, &doc) != nil {
		return map[string]any{"available": false, "entries": map[string]any{}, "recent": []any{}}, nil
	}
	if len(doc.Entries) == 0 {
		doc.Entries = json.RawMessage(`{}`)
	}
	if len(doc.Recent) == 0 {
		doc.Recent = json.RawMessage(`[]`)
	}
	return map[string]any{"available": true, "entries": doc.Entries, "recent": doc.Recent}, nil
}

func runtimeLogTail() (any, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	file, err := os.Open(filepath.Join(home, ".local", "state", "wezterm-runtime", "logs", "runtime.log"))
	if os.IsNotExist(err) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	lines := make([]string, 0, 500)
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		if len(lines) == 500 {
			copy(lines, lines[1:])
			lines = lines[:499]
		}
		lines = append(lines, strutil.Clip(scanner.Text(), 8192))
	}
	return lines, scanner.Err()
}
