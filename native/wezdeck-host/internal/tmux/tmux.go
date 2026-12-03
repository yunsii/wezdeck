// Package tmux: running the tmux CLI against a server socket.
package tmux

import "os/exec"

// Command: `tmux [-S socket] args…` ("" = the default server).
func Command(socket string, args ...string) *exec.Cmd {
	full := args
	if socket != "" {
		full = append([]string{"-S", socket}, args...)
	}
	return exec.Command("tmux", full...)
}
