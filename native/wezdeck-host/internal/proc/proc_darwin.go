package proc

import (
	"errors"
	"os/exec"
	"strconv"
	"strings"
)

func children(pid int) ([]int, error) {
	out, err := exec.Command("ps", "-axo", "pid=,ppid=").Output()
	if err != nil {
		return nil, err
	}
	return parsePsTable(string(out))[pid], nil
}

func comm(pid int) (string, error) {
	out, err := exec.Command("ps", "-o", "comm=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return "", err
	}
	return commName(string(out)), nil
}

func argv(pid int) ([]string, error) {
	out, err := exec.Command("ps", "-o", "args=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return nil, err
	}
	return strings.Fields(string(out)), nil
}

func cwds() ([]string, error) {
	// lsof exits 1 when some processes are unreadable but still prints the
	// rest; only an empty result counts as failure.
	out, _ := exec.Command("lsof", "-n", "-P", "-d", "cwd", "-Fn").Output()
	paths := parseLsofCwds(string(out))
	if len(paths) == 0 {
		return nil, errors.New("proc: lsof returned no working directories")
	}
	return paths, nil
}
