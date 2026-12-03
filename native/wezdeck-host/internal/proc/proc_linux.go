package proc

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Root is a var so tests can point it at a fake proc tree.
var Root = "/proc"

func children(pid int) ([]int, error) {
	raw, err := os.ReadFile(filepath.Join(Root, strconv.Itoa(pid), "task", strconv.Itoa(pid), "children"))
	if err != nil {
		return nil, err
	}
	var out []int
	for _, field := range strings.Fields(string(raw)) {
		if child, err := strconv.Atoi(field); err == nil && child > 0 {
			out = append(out, child)
		}
	}
	return out, nil
}

func comm(pid int) (string, error) {
	raw, err := os.ReadFile(filepath.Join(Root, strconv.Itoa(pid), "comm"))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

func argv(pid int) ([]string, error) {
	raw, err := os.ReadFile(filepath.Join(Root, strconv.Itoa(pid), "cmdline"))
	if err != nil {
		return nil, err
	}
	var out []string
	for _, part := range strings.Split(string(raw), "\x00") {
		if part != "" {
			out = append(out, part)
		}
	}
	return out, nil
}

func cwds() ([]string, error) {
	if _, err := os.Readlink(filepath.Join(Root, "self", "cwd")); err != nil {
		return nil, err
	}
	links, err := filepath.Glob(filepath.Join(Root, "[0-9]*", "cwd"))
	if err != nil {
		return nil, err
	}
	if len(links) == 0 {
		return nil, fmt.Errorf("proc: no processes under %s", Root)
	}
	var out []string
	for _, link := range links {
		if cwd, err := os.Readlink(link); err == nil {
			out = append(out, cwd)
		}
	}
	return out, nil
}
