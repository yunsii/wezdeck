package main

import (
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
)

var (
	wslDistroPattern = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	wslDistroOnce    sync.Once
	wslDistroValue   string
)

// wslDistroName is the WSL distro this host runs in, for commands the Web
// builds for Windows (`wsl.exe -d <name>`, VS Code remote URIs). A systemd
// unit has no WSL_DISTRO_NAME, so it falls back to `wslpath -w /`
// (\\wsl.localhost\<name>\). Empty outside WSL.
func wslDistroName() string {
	wslDistroOnce.Do(func() {
		wslDistroValue = detectWSLDistro(os.Getenv("WSL_DISTRO_NAME"), func() (string, error) {
			out, err := exec.Command("wslpath", "-w", "/").Output()
			return string(out), err
		})
	})
	return wslDistroValue
}

func detectWSLDistro(env string, rootUNC func() (string, error)) string {
	if wslDistroPattern.MatchString(env) {
		return env
	}
	unc, err := rootUNC()
	if err != nil {
		return ""
	}
	unc = strings.TrimSpace(unc)
	for _, prefix := range []string{`\\wsl.localhost\`, `\\wsl$\`} {
		if strings.HasPrefix(unc, prefix) {
			name := strings.SplitN(unc[len(prefix):], `\`, 2)[0]
			if wslDistroPattern.MatchString(name) {
				return name
			}
		}
	}
	return ""
}
