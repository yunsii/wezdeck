package main

// `session.git.diff {id, path, state}` (read): one changed file's diff, for
// the git drawer (web/src/features/session-git.tsx) — staged against HEAD,
// modified against the index, a conflict against HEAD (plain hunks with the
// markers, not a combined diff), an untracked file as all added. Only a path
// the checkout's status lists right now is read, so this never opens a file
// outside the changes; the patch is redacted and clipped like collab.diff's.

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const (
	gitDiffMaxLines = 2000
	gitDiffMaxBytes = 256 * 1024
)

type gitFileDiff struct {
	Path      string `json:"path"`
	State     string `json:"state"`
	Patch     string `json:"patch"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	Binary    bool   `json:"binary,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
	Redacted  bool   `json:"redacted,omitempty"`
}

func sessionGitDiff(args json.RawMessage) (any, error) {
	var a struct {
		ID    string `json:"id"`
		Path  string `json:"path"`
		State string `json:"state"`
	}
	if json.Unmarshal(args, &a) != nil || a.Path == "" {
		return nil, errors.New("session.git.diff: bad arguments")
	}
	cwd, err := sessionCheckout(a.ID)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	d, err := checkoutStatus(cwd)
	if err != nil {
		return nil, err
	}
	out, err := fileDiff(cwd, d.Files, a.Path, a.State)
	if err != nil {
		hostlog.Logf("session_git_diff", "state=%s outcome=refused err=%q", a.State, err.Error())
		return nil, err
	}
	hostlog.Logf("session_git_diff", "state=%s outcome=ok bytes=%d +%d -%d binary=%t truncated=%t ms=%d",
		a.State, len(out.Patch), out.Additions, out.Deletions, out.Binary, out.Truncated, time.Since(start).Milliseconds())
	return out, nil
}

// fileDiff: the diff of one entry of `files` (the status just read).
func fileDiff(cwd string, files []gitFile, path, state string) (gitFileDiff, error) {
	listed := false
	for _, f := range files {
		if f.Path == path && f.State == state {
			listed = true
			break
		}
	}
	if !listed {
		return gitFileDiff{}, errors.New("this file is no longer changed in that state — reopen the list")
	}
	if isSecretPath(path) {
		return gitFileDiff{}, errors.New("not shown: a path that holds secrets")
	}
	out := gitFileDiff{Path: path, State: state}
	var patch string
	switch state {
	case "untracked":
		patch, _ = untrackedFilePatch(cwd, path)
		if patch == "" {
			out.Binary = true // binary, empty, or not a regular file
		}
	case "staged", "modified", "conflict":
		args := []string{"diff", "--no-color", "--no-ext-diff", "--unified=3"}
		switch state {
		case "staged":
			args = append(args, "--cached")
		case "conflict":
			args = append(args, "HEAD")
		}
		raw, err := gitOutput(cwd, append(args, "--", path)...)
		if err != nil {
			return gitFileDiff{}, errors.New("git diff failed (or timed out)")
		}
		patch = extractUnifiedHunks(raw)
		if patch == "" && strings.Contains(raw, "Binary files ") {
			out.Binary = true
		}
	default:
		return gitFileDiff{}, errors.New("session.git.diff: unknown state")
	}
	if patch == "" {
		return out, nil
	}
	patch, out.Redacted = redactFileSecrets(patch)
	out.Additions, out.Deletions = countDiffLines(patch)
	out.Patch, out.Truncated = clipDiffPatch(patch, gitDiffMaxLines, gitDiffMaxBytes)
	return out, nil
}

// countDiffLines: the +/- lines of unified hunks (before clipping).
func countDiffLines(patch string) (add, del int) {
	for _, line := range strings.Split(patch, "\n") {
		switch {
		case strings.HasPrefix(line, "+"):
			add++
		case strings.HasPrefix(line, "-"):
			del++
		}
	}
	return add, del
}
