// Package proc answers the few process-table questions wezdeck-host needs
// (children, name, argv, working directories) on Linux and macOS. Linux
// reads /proc; macOS shells out to ps and lsof; other systems report
// ErrUnsupported so callers take their conservative branch.
package proc

import (
	"errors"
	"path/filepath"
	"strconv"
	"strings"
)

// ErrUnsupported means this system has no process-table backend.
var ErrUnsupported = errors.New("proc: process table not supported on this system")

// Children returns the direct child pids of pid.
func Children(pid int) ([]int, error) { return children(pid) }

// Comm returns the short executable name of pid (no directory).
func Comm(pid int) (string, error) { return comm(pid) }

// Argv returns the command line of pid. On macOS it is split on whitespace,
// so an argument containing spaces comes back as several entries.
func Argv(pid int) ([]string, error) { return argv(pid) }

// Cwds returns the working directory of every process this user can see.
// An error means the table could not be read; callers deciding whether a
// directory is free must treat that as "in use".
func Cwds() ([]string, error) { return cwds() }

// Descendants walks pid's process tree breadth-first, root included, and
// stops after limit pids. visit returns true to stop early.
func Descendants(root, limit int, visit func(pid int) bool) {
	if root <= 0 {
		return
	}
	pids := []int{root}
	for i := 0; i < len(pids) && i < limit; i++ {
		if visit(pids[i]) {
			return
		}
		kids, err := Children(pids[i])
		if err != nil {
			continue
		}
		pids = append(pids, kids...)
	}
}

// parsePsTable reads `ps -axo pid=,ppid=` output into ppid → children.
func parsePsTable(out string) map[int][]int {
	table := map[int][]int{}
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		pid, err1 := strconv.Atoi(fields[0])
		ppid, err2 := strconv.Atoi(fields[1])
		if err1 != nil || err2 != nil || pid <= 0 {
			continue
		}
		table[ppid] = append(table[ppid], pid)
	}
	return table
}

// parseLsofCwds reads `lsof -d cwd -Fn` output (p<pid> / f<fd> / n<path>
// records) into the list of paths.
func parseLsofCwds(out string) []string {
	var paths []string
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "n/") {
			paths = append(paths, line[1:])
		}
	}
	return paths
}

// commName trims the directory macOS ps prints in front of comm.
func commName(raw string) string {
	return filepath.Base(strings.TrimSpace(raw))
}
