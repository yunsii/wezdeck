package main

import (
	"errors"
	"testing"
)

func TestDetectWSLDistro(t *testing.T) {
	unc := func(s string) func() (string, error) { return func() (string, error) { return s, nil } }
	cases := []struct {
		name, env string
		root      func() (string, error)
		want      string
	}{
		{"env wins", "Ubuntu-24.04", unc(`\\wsl.localhost\Other\`), "Ubuntu-24.04"},
		{"systemd falls back to wslpath", "", unc("\\\\wsl.localhost\\Ubuntu-24.04\\\r\n"), "Ubuntu-24.04"},
		{"legacy wsl$ prefix", "", unc(`\\wsl$\Debian\`), "Debian"},
		{"unsafe env ignored", "a b", unc(`\\wsl.localhost\Ubuntu\`), "Ubuntu"},
		{"not WSL", "", func() (string, error) { return "", errors.New("no wslpath") }, ""},
		{"unexpected path", "", unc(`C:\`), ""},
		{"unsafe name rejected", "", unc(`\\wsl.localhost\a;b\`), ""},
	}
	for _, c := range cases {
		if got := detectWSLDistro(c.env, c.root); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}
