package main

// `session.file {id, path, line_start?, line_end?}` (read): inspect a text,
// Markdown, or code file referenced by a session (Agy artifacts, Claude plans,
// Grok plans, or files inside the session's checkout / repository) from the
// web console — including remote mode over the relay.
//
// Security boundaries:
//   - only regular UTF-8 text files inside the session's allowed roots
//     (pane cwd, git repo root, this session's Agy brain dir, this session's
//     Grok session dir, or ~/.claude/plans/*.md), checked after EvalSymlinks;
//   - failing those, a file inside any checkout (primary or linked worktree)
//     of a repository the host already knows (`repos`, session.new's list),
//     so a reply can point at a sibling repo's doc; a repository whose root
//     is $HOME or above it is never one;
//   - a pane cwd / repo root that is $HOME or above it is not a root;
//   - secret-like filenames (.env, *.env, *.pem, *.key, shared.env, …) and
//     credential directories (.git, .ssh, .gnupg, .aws, shell-env.d,
//     wezterm-x/local) are refused, and common API tokens, URL-embedded
//     credentials and private key blocks in content are redacted before
//     leaving the host;
//   - capped at sessionFileMaxBytes (256 KiB) with clean UTF-8 line truncation;
//   - images (session_file_image.go): an SVG is text read as above, marked
//     kind "image"; a PNG / JPEG / GIF / WebP answers kind "image" with no
//     content, its bytes then fetched with `raw: true` in 48 KB chunks, up
//     to sessionFileImageMaxBytes — the same roots and refusals.

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

const (
	sessionFileMaxBytes = 256 << 10
	sessionFileMaxPath  = 1024
)

type sessionFileArgs struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	LineStart int    `json:"line_start,omitempty"`
	LineEnd   int    `json:"line_end,omitempty"`
	// raw: an image's bytes from offset, in chunks (session_file_image.go)
	Raw    bool  `json:"raw,omitempty"`
	Offset int64 `json:"offset,omitempty"`
}

type sessionFileReply struct {
	V          int    `json:"v"`
	OK         bool   `json:"ok"`
	Path       string `json:"path"`
	RelPath    string `json:"rel_path,omitempty"`
	Name       string `json:"name"`
	Kind       string `json:"kind"` // markdown | code | text | image
	Lang       string `json:"lang,omitempty"`
	Mime       string `json:"mime,omitempty"` // kind image
	Content    string `json:"content"`
	Size       int64  `json:"size"`
	TotalLines int    `json:"total_lines"`
	Truncated  bool   `json:"truncated,omitempty"`
	Redacted   bool   `json:"redacted,omitempty"`
	LineStart  int    `json:"line_start,omitempty"`
	LineEnd    int    `json:"line_end,omitempty"`
	Mtime      int64  `json:"mtime"`

	scope string // session | known_repo, for the session_file log row
}

// knownFileRepoRoots lists the primary checkouts of the repositories the host
// knows (session.new's `repos`); a variable so tests can swap it.
var knownFileRepoRoots = func() []string {
	repos := knownRepos()
	out := make([]string, 0, len(repos))
	for _, r := range repos {
		out = append(out, r.Root)
	}
	return out
}

// knownRepoCheckout returns the checkout (primary or linked worktree) that
// holds resolved when its repository is one the host knows, else "".
func knownRepoCheckout(resolved, home string) string {
	_, root, worktree := gitRepoMeta(filepath.Dir(resolved))
	if root == "" || worktree == "" {
		return ""
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return ""
	}
	realWorktree, err := filepath.EvalSymlinks(worktree)
	if err != nil || !pathWithinRoot(resolved, realWorktree) {
		return ""
	}
	if home != "" {
		if realHome, err := filepath.EvalSymlinks(home); err == nil && pathWithinRoot(realHome, realRoot) {
			return ""
		}
	}
	for _, k := range knownFileRepoRoots() {
		if realK, err := filepath.EvalSymlinks(k); err == nil && realK == realRoot {
			return realWorktree
		}
	}
	return ""
}

var (
	fileLineFragRe = regexp.MustCompile(`#L(\d+)(?:-L?(\d+))?$`)
	secretPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----`),
		regexp.MustCompile(`\bsk-ant-[A-Za-z0-9_-]{20,}\b`),
		regexp.MustCompile(`\bsk-proj-[A-Za-z0-9_-]{20,}\b`),
		regexp.MustCompile(`\bsk-[A-Za-z0-9]{24,}\b`),
		regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{20,}\b`),
		regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{20,}\b`),
		regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{30,}\b`),
		regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),
		// credentials embedded in a URL (a git remote with a token in it)
		regexp.MustCompile(`(?i)\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@`),
	}
	fileLangByExt = map[string]string{
		"ts": "typescript", "mts": "typescript", "cts": "typescript", "tsx": "tsx",
		"js": "javascript", "mjs": "javascript", "cjs": "javascript", "jsx": "jsx",
		"go": "go", "sh": "shellscript", "bash": "shellscript", "zsh": "shellscript",
		"lua": "lua", "py": "python", "json": "json", "jsonc": "json",
		"css": "css", "md": "markdown", "markdown": "markdown", "mdx": "markdown",
		"yml": "yaml", "yaml": "yaml", "cs": "csharp", "toml": "toml",
		"html": "html", "ps1": "powershell", "rs": "rust", "sql": "sql",
	}
)

type allowedRoot struct {
	path     string
	mdOnly   bool
	labelRel bool
}

func parseFileRequestPath(raw string) (path string, lineStart, lineEnd int, err error) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > sessionFileMaxPath || strings.ContainsRune(s, 0) {
		return "", 0, 0, errors.New("invalid file path")
	}
	if m := fileLineFragRe.FindStringSubmatchIndex(s); m != nil {
		lineStart, _ = strconv.Atoi(s[m[2]:m[3]])
		if m[4] >= 0 {
			lineEnd, _ = strconv.Atoi(s[m[4]:m[5]])
		}
		s = s[:m[0]]
	}
	if strings.HasPrefix(s, "file://") {
		u, parseErr := url.Parse(s)
		if parseErr != nil || (u.Host != "" && u.Host != "localhost") {
			return "", 0, 0, errors.New("invalid file URL")
		}
		s = u.Path
	}
	if s == "" || strings.ContainsRune(s, 0) {
		return "", 0, 0, errors.New("invalid file path")
	}
	return filepath.Clean(s), lineStart, lineEnd, nil
}

func sessionAllowedRoots(id, cwd, repoRoot, home string) []allowedRoot {
	var roots []allowedRoot
	seen := map[string]bool{}
	add := func(p string, mdOnly, labelRel bool) {
		if p == "" {
			return
		}
		realPath, err := filepath.EvalSymlinks(p)
		if err != nil {
			return
		}
		key := realPath + "|" + strconv.FormatBool(mdOnly)
		if seen[key] {
			return
		}
		seen[key] = true
		roots = append(roots, allowedRoot{path: realPath, mdOnly: mdOnly, labelRel: labelRel})
	}
	// a pane parked in $HOME (or above it) would open the whole home
	// directory — ~/.ssh, shell history, ~/.config/shell-env.d — to a read
	realHome := ""
	if home != "" {
		realHome, _ = filepath.EvalSymlinks(home)
	}
	addWorkDir := func(p string) {
		if p == "" {
			return
		}
		if realHome != "" {
			if realPath, err := filepath.EvalSymlinks(p); err == nil && pathWithinRoot(realHome, realPath) {
				return
			}
		}
		add(p, false, true)
	}
	addWorkDir(cwd)
	addWorkDir(repoRoot)
	if home != "" && attention.SessionIDPattern.MatchString(id) {
		add(filepath.Join(home, ".gemini", "antigravity-cli", "brain", id), false, false)
		add(filepath.Join(home, ".claude", "plans"), true, false)
		if matches, err := filepath.Glob(filepath.Join(home, ".grok", "sessions", "*", id)); err == nil {
			for _, m := range matches {
				add(m, false, false)
			}
		}
	}
	return roots
}

func pathWithinRoot(target, root string) bool {
	if target == root {
		return true
	}
	sep := string(filepath.Separator)
	if !strings.HasSuffix(root, sep) {
		root += sep
	}
	return strings.HasPrefix(target, root)
}

func isSecretFileName(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	ext := strings.ToLower(filepath.Ext(base))
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		switch base {
		case ".env.example", ".env.sample", ".env.template":
			return false
		default:
			return true
		}
	}
	switch base {
	case "shared.env", "kimi.env", "agent-tools.env",
		".npmrc", ".netrc", ".pypirc", ".git-credentials",
		"kubeconfig", "credentials.json", "auth.json",
		"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa":
		return true
	}
	for _, prefix := range []string{"id_rsa.", "id_ed25519.", "id_ecdsa.", "id_dsa."} {
		if strings.HasPrefix(base, prefix) && ext != ".pub" {
			return true
		}
	}
	switch ext {
	case ".pem", ".key", ".p12", ".pfx", ".kdbx", ".jks", ".env":
		return true
	}
	if strings.Contains(base, "secret") || strings.Contains(base, "credential") {
		switch ext {
		case "", ".env", ".json", ".yaml", ".yml", ".toml", ".ini", ".conf", ".txt":
			return true
		}
	}
	return false
}

// isSecretPath refuses whole directories whose files hold credentials
// whatever their names: git internals (.git/config carries remote tokens),
// ssh / gpg / aws state, the managed env dir, and this repo's private
// machine overrides (wezterm-x/local, gitignored).
func isSecretPath(path string) bool {
	parts := strings.Split(filepath.ToSlash(path), "/")
	for i, part := range parts {
		switch part {
		case ".git", ".ssh", ".gnupg", ".aws", "shell-env.d":
			return true
		case "local":
			if i > 0 && parts[i-1] == "wezterm-x" {
				return true
			}
		}
	}
	return false
}

func redactFileSecrets(text string) (string, bool) {
	redacted := false
	out := text
	for _, re := range secretPatterns {
		if re.MatchString(out) {
			redacted = true
			out = re.ReplaceAllString(out, "«redacted»")
		}
	}
	return out, redacted
}

func classifyFile(path string) (kind, lang string) {
	ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(path)), ".")
	lang = fileLangByExt[ext]
	switch {
	case lang == "markdown":
		return "markdown", "markdown"
	case lang != "":
		return "code", lang
	default:
		return "text", ""
	}
}

type resolvedSessionFile struct {
	path, relPath, scope string
	info                 os.FileInfo
	lineStart, lineEnd   int
}

func readSessionFile(id, rawPath string, lineStart, lineEnd int, cwd, repoRoot, home string) (*sessionFileReply, error) {
	r, err := resolveSessionFile(id, rawPath, lineStart, lineEnd, cwd, repoRoot, home)
	if err != nil {
		return nil, err
	}
	resolved, relPath, scope, info := r.path, r.relPath, r.scope, r.info
	lineStart, lineEnd = r.lineStart, r.lineEnd
	mime := imageMime(resolved)
	if mime != "" && mime != "image/svg+xml" {
		return rasterFileReply(r, mime)
	}

	f, err := os.Open(resolved)
	if err != nil {
		return nil, errors.New("cannot open file")
	}
	defer f.Close()

	raw, err := io.ReadAll(io.LimitReader(f, sessionFileMaxBytes+1))
	if err != nil {
		return nil, errors.New("cannot read file")
	}
	sample := raw
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return nil, errors.New("binary file cannot be previewed")
	}

	truncated := false
	if len(raw) > sessionFileMaxBytes {
		truncated = true
		raw = raw[:sessionFileMaxBytes]
		if nl := bytes.LastIndexByte(raw, '\n'); nl > 0 {
			raw = raw[:nl+1]
		} else {
			for len(raw) > 0 && !utf8.Valid(raw) {
				raw = raw[:len(raw)-1]
			}
		}
	}

	text := strings.ReplaceAll(string(raw), "\r\n", "\n")
	text, redacted := redactFileSecrets(text)
	kind, lang := classifyFile(resolved)
	if mime != "" {
		kind = "image"
	}
	return &sessionFileReply{
		V:          1,
		OK:         true,
		Path:       resolved,
		RelPath:    relPath,
		Name:       filepath.Base(resolved),
		Kind:       kind,
		Lang:       lang,
		Mime:       mime,
		Content:    text,
		Size:       info.Size(),
		TotalLines: lineCount(text),
		Truncated:  truncated,
		Redacted:   redacted,
		LineStart:  lineStart,
		LineEnd:    lineEnd,
		Mtime:      info.ModTime().UnixMilli(),
		scope:      scope,
	}, nil
}

// resolveSessionFile turns a requested path into a regular, non-secret file
// inside the session's allowed roots or a known checkout (see the header).
func resolveSessionFile(id, rawPath string, lineStart, lineEnd int, cwd, repoRoot, home string) (*resolvedSessionFile, error) {
	cleanPath, fragStart, fragEnd, err := parseFileRequestPath(rawPath)
	if err != nil {
		return nil, err
	}
	if lineStart <= 0 && fragStart > 0 {
		lineStart = fragStart
	}
	if lineEnd <= 0 && fragEnd > 0 {
		lineEnd = fragEnd
	}
	if lineStart > 0 && lineEnd > 0 && lineEnd < lineStart {
		lineEnd = lineStart
	}

	target := cleanPath
	if home != "" && (target == "~" || strings.HasPrefix(target, "~/")) {
		target = filepath.Join(home, strings.TrimPrefix(target, "~"))
	}
	if !filepath.IsAbs(target) {
		baseDir := cwd
		if baseDir == "" {
			baseDir = repoRoot
		}
		if baseDir == "" {
			return nil, errors.New("relative file path requires an active session directory")
		}
		candidate := filepath.Join(baseDir, target)
		if _, statErr := os.Stat(candidate); statErr != nil && repoRoot != "" && repoRoot != baseDir {
			if alt := filepath.Join(repoRoot, target); func() bool { _, e := os.Stat(alt); return e == nil }() {
				candidate = alt
			}
		}
		target = candidate
	}

	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, errors.New("file not found")
		}
		return nil, errors.New("cannot resolve file path")
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return nil, errors.New("file not found")
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	if isSecretFileName(resolved) || isSecretPath(resolved) {
		return nil, errors.New("refused to read a secret or credential file")
	}

	roots := sessionAllowedRoots(id, cwd, repoRoot, home)
	matched := false
	relPath := ""
	ext := strings.ToLower(filepath.Ext(resolved))
	for _, root := range roots {
		if !pathWithinRoot(resolved, root.path) {
			continue
		}
		if root.mdOnly && ext != ".md" && ext != ".markdown" {
			continue
		}
		matched = true
		if root.labelRel && relPath == "" {
			if rel, relErr := filepath.Rel(root.path, resolved); relErr == nil && !strings.HasPrefix(rel, "..") {
				relPath = filepath.ToSlash(rel)
			}
		}
	}
	scope := "session"
	if !matched {
		checkout := knownRepoCheckout(resolved, home)
		if checkout == "" {
			return nil, errors.New("file is outside this session's allowed scope")
		}
		scope = "known_repo"
		if rel, relErr := filepath.Rel(checkout, resolved); relErr == nil {
			relPath = filepath.Base(checkout) + "/" + filepath.ToSlash(rel)
		}
	}

	return &resolvedSessionFile{path: resolved, relPath: relPath, scope: scope, info: info,
		lineStart: lineStart, lineEnd: lineEnd}, nil
}

func sessionFile(args json.RawMessage) (any, error) {
	var a sessionFileArgs
	if json.Unmarshal(args, &a) != nil || !attention.SessionIDPattern.MatchString(a.ID) {
		return nil, errors.New("invalid session id")
	}
	start := time.Now()
	active, recent, err := attention.Read()
	if err != nil {
		return nil, err
	}
	entries := liveSessionsFrom(active, recent)
	cwd, repoRoot := "", ""
	if e, ok := entries[a.ID]; ok {
		if p, alive := paneInfo(e); alive && p != "" {
			cwd = p
			_, repoRoot, _ = gitRepoMeta(cwd)
		}
	} else {
		found := false
		for _, r := range recent {
			if r.SessionID == a.ID && !sessionWasClosed(a.ID) {
				found = true
				break
			}
		}
		if !found {
			return nil, errors.New("session not found (ended or not tracked)")
		}
	}
	home, _ := os.UserHomeDir()
	if a.Raw {
		chunk, err := readSessionFileRaw(a.ID, a.Path, a.Offset, cwd, repoRoot, home)
		if sessionFileFallbackErr(err) {
			if data, mime, _, terr := transcriptImageForPath(a.ID, a.Path, home); terr == nil {
				return serveImage(data, mime, a.Offset)
			}
		}
		if err != nil {
			hostlog.Logf("session_file", "id=%s raw=true err=%q ms=%d", a.ID, err.Error(), time.Since(start).Milliseconds())
		}
		return chunk, err
	}
	reply, err := readSessionFile(a.ID, a.Path, a.LineStart, a.LineEnd, cwd, repoRoot, home)
	if sessionFileFallbackErr(err) {
		// an image this session Read outside its roots (session_file_transcript.go)
		if data, mime, target, terr := transcriptImageForPath(a.ID, a.Path, home); terr == nil {
			reply, err = transcriptImageReply(target, mime, len(data)), nil
		}
	}
	if err != nil {
		hostlog.Logf("session_file", "id=%s err=%q ms=%d", a.ID, err.Error(), time.Since(start).Milliseconds())
		return nil, err
	}
	hostlog.Logf("session_file", "id=%s scope=%s kind=%s bytes=%d truncated=%v redacted=%v ms=%d",
		a.ID, reply.scope, reply.Kind, len(reply.Content), reply.Truncated, reply.Redacted, time.Since(start).Milliseconds())
	return reply, nil
}
