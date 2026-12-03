package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

var terminalPluginID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// runTerminalClient keeps terminal selection on the existing WSL bridge.
// The Windows Runtime validates the HTTP origin; this command accepts only
// status or one plugin id and never receives an executable path from Web.
func runTerminalClient(action string, payload json.RawMessage) (any, error) {
	root := wezrepo.Root()
	if root == "" {
		return nil, errors.New("repo root is empty")
	}
	args := []string{action}
	if action == "select" {
		var request struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(payload, &request); err != nil {
			return nil, fmt.Errorf("invalid terminal selection: %w", err)
		}
		if len(request.ID) > 48 || !terminalPluginID.MatchString(request.ID) {
			return nil, errors.New("invalid terminal plugin id")
		}
		args = append(args, request.ID)
	} else if action != "status" {
		return nil, fmt.Errorf("unknown terminal action: %s", action)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(root, "scripts/runtime/cli/wezdeck-terminal-client"), args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, errors.New("terminal selector timed out")
		}
		detail := strings.TrimSpace(stderr.String())
		if detail == "" {
			detail = err.Error()
		}
		return nil, errors.New(detail)
	}
	var result any
	if err := json.Unmarshal(stdout.Bytes(), &result); err != nil {
		return nil, fmt.Errorf("terminal selector returned invalid JSON: %w", err)
	}
	return result, nil
}
