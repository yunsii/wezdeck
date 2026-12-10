package main

// `session.git.commit {id, sha}` (read): one commit of the session's
// checkout — its whole message and each file's hunks — for the git drawer's
// 提交 tab (web/src/features/session-git-commit.tsx). A merge shows its
// change against the first parent. Redacted and clipped like
// session.git.diff, with one budget across the commit's files.

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"
)

const (
	gitCommitFilesMax = 100
	gitCommitBodyMax  = 4000
)

var gitSHAPattern = regexp.MustCompile(`^[0-9a-f]{4,40}$`)

type gitCommitFile struct {
	Path      string `json:"path"`
	Status    string `json:"status"` // A | D | M
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	Binary    bool   `json:"binary,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
	Patch     string `json:"patch"`
}

type gitCommitDetail struct {
	SHA       string          `json:"sha"`
	Subject   string          `json:"subject"`
	Body      string          `json:"body,omitempty"`
	Author    string          `json:"author"`
	At        int64           `json:"at"` // ms
	Files     []gitCommitFile `json:"files"`
	Truncated bool            `json:"truncated,omitempty"`
}

func sessionGitCommit(args json.RawMessage) (any, error) {
	var a struct {
		ID  string `json:"id"`
		SHA string `json:"sha"`
	}
	if json.Unmarshal(args, &a) != nil || !gitSHAPattern.MatchString(a.SHA) {
		return nil, errors.New("session.git.commit: bad arguments")
	}
	cwd, err := sessionCheckout(a.ID)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	d, err := commitDetail(cwd, a.SHA)
	if err != nil {
		hostlog.Logf("session_git_commit", "outcome=error err=%q", err.Error())
		return nil, err
	}
	add, del := 0, 0
	for _, f := range d.Files {
		add += f.Additions
		del += f.Deletions
	}
	hostlog.Logf("session_git_commit", "outcome=ok files=%d +%d -%d truncated=%t ms=%d",
		len(d.Files), add, del, d.Truncated, time.Since(start).Milliseconds())
	return d, nil
}

func commitDetail(cwd, sha string) (gitCommitDetail, error) {
	// `--` after the revision: a sha that is also a path name stays a revision
	head, err := gitOutput(cwd, "-c", "core.quotePath=false", "show", "-s", "--format=%h%x1f%s%x1f%an%x1f%ct%x1f%b", sha+"^{commit}", "--")
	if err != nil {
		return gitCommitDetail{}, errors.New("no such commit in this checkout")
	}
	f := strings.SplitN(strings.TrimRight(head, "\n"), "\x1f", 5)
	if len(f) != 5 {
		return gitCommitDetail{}, errors.New("unreadable commit")
	}
	at, _ := strconv.ParseInt(f[3], 10, 64)
	body, _ := redactFileSecrets(strings.TrimSpace(f[4]))
	d := gitCommitDetail{SHA: f[0], Subject: f[1], Author: f[2], At: at * 1000, Body: strutil.Clip(body, gitCommitBodyMax), Files: []gitCommitFile{}}

	show := []string{"-c", "core.quotePath=false", "show", "--format=", "--no-color", "--no-ext-diff", "--no-renames", "--diff-merges=first-parent"}
	num, err := gitOutput(cwd, append(show, "--numstat", sha, "--")...)
	if err != nil {
		return gitCommitDetail{}, errors.New("git show failed (or timed out)")
	}
	raw, err := gitOutput(cwd, append(show, "--unified=3", sha, "--")...)
	if err != nil {
		return gitCommitDetail{}, errors.New("git show failed (or timed out)")
	}
	// numstat and the patch list the files in the same order
	chunks := splitDiffChunks(raw)
	budget := gitDiffMaxBytes
	lines := gitDiffMaxLines
	for i, line := range strings.Split(strings.TrimSpace(num), "\n") {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) != 3 {
			continue
		}
		if len(d.Files) >= gitCommitFilesMax {
			d.Truncated = true
			break
		}
		file := gitCommitFile{Path: parts[2], Status: "M"}
		if parts[0] == "-" {
			file.Binary = true
		} else {
			file.Additions, _ = strconv.Atoi(parts[0])
			file.Deletions, _ = strconv.Atoi(parts[1])
		}
		chunk := ""
		if i < len(chunks) {
			chunk = chunks[i]
		}
		switch {
		case strings.Contains(chunk, "\nnew file mode"):
			file.Status = "A"
		case strings.Contains(chunk, "\ndeleted file mode"):
			file.Status = "D"
		}
		if !file.Binary && !isSecretPath(file.Path) {
			if patch := extractUnifiedHunks(chunk); patch != "" {
				if budget <= 0 || lines <= 0 {
					file.Truncated, d.Truncated = true, true
				} else {
					patch, _ = redactFileSecrets(patch)
					file.Patch, file.Truncated = clipDiffPatch(patch, lines, budget)
					if file.Truncated {
						d.Truncated = true
					}
					budget -= len(file.Patch)
					lines -= strings.Count(file.Patch, "\n") + 1
				}
			}
		}
		d.Files = append(d.Files, file)
	}
	return d, nil
}

// splitDiffChunks: a patch cut at each `diff --git` header, one per file.
func splitDiffChunks(raw string) []string {
	var chunks []string
	for _, part := range strings.Split("\n"+raw, "\ndiff --git ") {
		if strings.TrimSpace(part) == "" {
			continue
		}
		chunks = append(chunks, "diff --git "+part)
	}
	return chunks
}
