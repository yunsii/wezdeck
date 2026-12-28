package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
)

type catalogEntry struct {
	Key       string        `json:"key"`
	ID        string        `json:"id"`
	Agent     string        `json:"agent"`
	Profile   string        `json:"profile"`
	Cwd       string        `json:"cwd"`
	Worktree  string        `json:"worktree"`
	RepoRoot  string        `json:"repo_root"`
	RepoLabel string        `json:"repo_label"`
	Path      string        `json:"path"`
	Title     string        `json:"title,omitempty"`
	Prompt    string        `json:"prompt,omitempty"`
	Tasks     []historyTask `json:"tasks,omitempty"`
	TaskKind  string        `json:"task_kind,omitempty"`
	At        int64         `json:"at"`
	Size      int64         `json:"size"`
	ModTime   int64         `json:"mod_time"`
	TitleRev  int64         `json:"title_rev"`
}

type catalogDisk struct {
	Version   int                     `json:"version"`
	IndexedAt int64                   `json:"indexed_at"`
	Entries   map[string]catalogEntry `json:"entries"`
}

var catalogState struct {
	sync.Mutex
	path      string
	entries   map[string]catalogEntry
	indexedAt int64
	checkedAt time.Time
	scanning  bool
}

func catalogPath() string {
	if path := os.Getenv("WEZDECK_SESSION_CATALOG_FILE"); path != "" {
		return path
	}
	if path := os.Getenv("WEZDECK_ATTENTION_FILE"); path != "" {
		return path + ".catalog.json"
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezdeck", "session-catalog.json")
}

func catalogKey(profile, id string) string { return profile + ":" + id }

func catalogTitleRevision(id, agent, path string, titles map[string]autoTitleEntry, codexIndexAt int64) int64 {
	revision := titles[id].UpdatedAt * int64(time.Millisecond)
	if agent == "codex" && codexIndexAt > revision {
		revision = codexIndexAt
	}
	if agent == "grok" {
		if info, err := os.Stat(filepath.Join(filepath.Dir(path), "summary.json")); err == nil && info.ModTime().UnixNano() > revision {
			revision = info.ModTime().UnixNano()
		}
	}
	return revision
}

func readCatalogDisk(path string) catalogDisk {
	var doc catalogDisk
	body, err := os.ReadFile(path)
	if err == nil && json.Unmarshal(body, &doc) == nil && doc.Version == 1 && doc.Entries != nil {
		return doc
	}
	return catalogDisk{Version: 1, Entries: map[string]catalogEntry{}}
}

func writeCatalogDisk(path string, doc catalogDisk) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	body, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".session-catalog-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err := f.Chmod(0600); err != nil {
		_ = f.Close()
		return err
	}
	if _, err := f.Write(body); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func catalogSnapshot() (map[string]catalogEntry, int64, bool) {
	path := catalogPath()
	catalogState.Lock()
	if catalogState.path != path {
		doc := readCatalogDisk(path)
		catalogState.path = path
		catalogState.entries = doc.Entries
		catalogState.indexedAt = doc.IndexedAt
		catalogState.checkedAt = time.UnixMilli(doc.IndexedAt)
		catalogState.scanning = false
	}
	if !catalogState.scanning && time.Since(catalogState.checkedAt) >= 30*time.Second {
		previous := catalogState.entries
		catalogState.checkedAt = time.Now()
		catalogState.scanning = true
		go refreshCatalog(path, previous)
	}
	entries, indexedAt, scanning := catalogState.entries, catalogState.indexedAt, catalogState.scanning
	catalogState.Unlock()
	return entries, indexedAt, scanning
}

func refreshCatalog(path string, previous map[string]catalogEntry) {
	started := time.Now()
	home, _ := os.UserHomeDir()
	entries := buildCatalog(home, previous)
	doc := catalogDisk{Version: 1, IndexedAt: time.Now().UnixMilli(), Entries: entries}
	if err := writeCatalogDisk(path, doc); err != nil {
		hostlog.Logf("session_catalog", "outcome=save_failed count=%d ms=%d error=%q", len(entries), time.Since(started).Milliseconds(), err.Error())
	}
	catalogState.Lock()
	if catalogState.path == path {
		catalogState.entries = entries
		catalogState.indexedAt = doc.IndexedAt
		catalogState.scanning = false
	}
	catalogState.Unlock()
	hostlog.Logf("session_catalog", "outcome=refreshed count=%d ms=%d", len(entries), time.Since(started).Milliseconds())
}

func buildCatalog(home string, previous map[string]catalogEntry) map[string]catalogEntry {
	return buildCatalogFor(home, previous, "")
}

// buildCatalogFor keeps only the conversations of one checkout (all of them
// when tree is "").
func buildCatalogFor(home string, previous map[string]catalogEntry, tree string) map[string]catalogEntry {
	out := make(map[string]catalogEntry, len(previous))
	titles := loadAutoTitles()
	// one read of the markers: they sit on the Windows drive, and asking for
	// each of 3200 conversations made one 处理完 wait 22 s (2026-12-17)
	closed := closedSessionsSet()
	archive := newArchiveProbe()
	codexIndexAt := int64(0)
	if info, err := os.Stat(filepath.Join(home, ".codex", "session_index.jsonl")); err == nil {
		codexIndexAt = info.ModTime().UnixNano()
	}
	worktrees := map[string]struct{ root, label, worktree string }{}
	add := func(id, agent, profile, cwd, path, prompt string) {
		if !attention.SessionIDPattern.MatchString(id) || isPendingSessionID(id) || cwd == "" ||
			(closed[id] && archive.marker(id) == nil) {
			return
		}
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			return
		}
		meta, checked := worktrees[cwd]
		if !checked {
			if dir, statErr := os.Stat(cwd); statErr == nil && dir.IsDir() {
				_, root, tree := gitRepoMeta(cwd)
				if root != "" && tree != "" {
					meta = struct{ root, label, worktree string }{root, repoLabelFor(root), tree}
				}
			}
			worktrees[cwd] = meta
		}
		key := catalogKey(profile, id)
		if meta.root == "" {
			old, ok := previous[key]
			if !ok {
				if !closed[id] {
					return
				}
				marker, marked := readSessionArchive(id)
				if !marked {
					return
				}
				old = catalogEntry{ID: id, Cwd: cwd, Worktree: marker.Worktree,
					RepoRoot: marker.Repo, RepoLabel: repoLabelFor(marker.Repo), Path: path}
			} else if old.Cwd != cwd || old.Path != path {
				return
			}
			if tree != "" && old.Worktree != tree {
				return
			}
			if _, ok := archive.branch(old); !ok {
				return
			}
			meta = struct{ root, label, worktree string }{old.RepoRoot, old.RepoLabel, old.Worktree}
		}
		if tree != "" && meta.worktree != tree {
			return
		}
		titleRev := catalogTitleRevision(id, agent, path, titles, codexIndexAt)
		if old, ok := previous[key]; ok && old.Path == path && old.Size == info.Size() &&
			old.ModTime == info.ModTime().UnixNano() && old.TitleRev == titleRev && old.Cwd == cwd &&
			(prompt == "" || old.Prompt == prompt) {
			out[key] = old
			return
		}
		entry := catalogEntry{Key: key, ID: id, Agent: agent, Profile: profile, Cwd: cwd,
			Worktree: meta.worktree, RepoRoot: meta.root, RepoLabel: meta.label, Path: path,
			Title: catalogTitle(id, path, agent, titles), Prompt: prompt, Size: info.Size(),
			ModTime: info.ModTime().UnixNano(), TitleRev: titleRev, At: lastTurnAt(path, agent)}
		if entry.At == 0 {
			entry.At = info.ModTime().UnixMilli()
		}
		entry.Tasks, entry.TaskKind = catalogTasks(id, path, agent, titles)
		if entry.Prompt == "" && entry.TaskKind == "prompts" && len(entry.Tasks) > 0 {
			entry.Prompt = entry.Tasks[len(entry.Tasks)-1].Text
		}
		out[key] = entry
	}
	for _, profile := range []struct{ name, root string }{
		{"claude", filepath.Join(home, ".claude")},
		{"claude_sub2api", filepath.Join(home, ".config", "claude-profiles", "home")},
		{"claude_kimi", filepath.Join(home, ".config", "claude-profiles", "kimi-home")},
	} {
		paths, _ := filepath.Glob(filepath.Join(profile.root, "projects", "*", "*.jsonl"))
		for _, path := range paths {
			id := strings.TrimSuffix(filepath.Base(path), ".jsonl")
			add(id, "claude", profile.name, transcriptCwd(path), path, "")
		}
	}
	_ = filepath.WalkDir(filepath.Join(home, ".codex", "sessions"), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasPrefix(entry.Name(), "rollout-") || !strings.HasSuffix(entry.Name(), ".jsonl") {
			return nil
		}
		cwd, subagent := codexRolloutMeta(path)
		if !subagent {
			add(codexIDFromRollout(path), "codex", "codex", cwd, path, "")
		}
		return nil
	})
	paths, _ := filepath.Glob(filepath.Join(home, ".grok", "sessions", "*", "*", "chat_history.jsonl"))
	for _, path := range paths {
		cwd, err := url.PathUnescape(filepath.Base(filepath.Dir(filepath.Dir(path))))
		if err == nil && filepath.IsAbs(cwd) {
			add(filepath.Base(filepath.Dir(path)), "grok", "grok", cwd, path, "")
		}
	}
	// Agy brain directories do not record cwd. Preserve only mappings already
	// proven by a pane or by an earlier catalog snapshot.
	for _, old := range previous {
		if old.Agent == "agy" {
			add(old.ID, "agy", old.Profile, old.Cwd, old.Path, old.Prompt)
		}
	}
	active, recent, err := attention.Read()
	if err == nil {
		live, panes, _ := liveSessionsWithContext(active, recent)
		for id, row := range live {
			if sessionAgentFamily(row) != "agy" {
				continue
			}
			p, ok := panes[row.TmuxSocket+"|"+row.TmuxPane]
			path, agent := findTranscript(id)
			if ok && agent == "agy" {
				add(id, "agy", "agy", p.cwd, path, row.LastUserPrompt)
			}
		}
	}
	return out
}

func catalogTitle(id, path, agent string, titles map[string]autoTitleEntry) string {
	if manual := manualSessionTitle(id, path, agent); manual != "" {
		return manual
	}
	if title := strings.TrimSpace(titles[id].Title); title != "" {
		return title
	}
	return readSessionTitle(path, agent)
}

func catalogTasks(id, path, agent string, titles map[string]autoTitleEntry) ([]historyTask, string) {
	if recorded := seedHistoryFromEntry(titles[id]); len(recorded) > 0 {
		tasks := make([]historyTask, 0, len(recorded))
		for _, item := range recorded {
			if item.Title != "" {
				tasks = append(tasks, historyTask{Text: strutil.Clip(item.Title, 140), At: item.At})
			}
		}
		if len(tasks) > 0 {
			return tasks, "titles"
		}
	}
	return historyPromptTasks(path, agent)
}

func catalogEntryValid(entry catalogEntry) error {
	if !attention.SessionIDPattern.MatchString(entry.ID) || (sessionWasClosed(entry.ID) && !sessionArchiveAvailable(entry.ID, time.Now())) ||
		entry.Path == "" || entry.Cwd == "" || entry.Worktree == "" {
		return errors.New("session catalog entry is unavailable")
	}
	if _, err := os.Stat(entry.Path); err != nil {
		return errors.New("conversation transcript is unavailable")
	}
	if info, err := os.Stat(entry.Cwd); err == nil && info.IsDir() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "git", "-C", entry.Cwd,
			"rev-parse", "--show-toplevel", "--git-common-dir").Output()
		parts := strings.Split(strings.TrimSpace(string(out)), "\n")
		if err != nil || len(parts) != 2 {
			return errors.New("the original worktree is no longer registered")
		}
		common := parts[1]
		if !filepath.IsAbs(common) {
			common = filepath.Clean(filepath.Join(entry.Cwd, common))
		}
		if parts[0] != entry.Worktree || mainWorktreeFromGitCommon(common) != entry.RepoRoot {
			return errors.New("the original worktree is no longer registered")
		}
	} else if !os.IsNotExist(err) || entry.Cwd != entry.Worktree {
		return errors.New("the original worktree no longer exists")
	} else if _, ok := archivedCheckoutBranch(entry); !ok {
		return errors.New("the original worktree is unavailable for restoration")
	}
	home, _ := os.UserHomeDir()
	under := func(root string) bool {
		rel, err := filepath.Rel(root, entry.Path)
		return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
	}
	fixture := os.Getenv("WEZDECK_ATTENTION_FILE") != "" &&
		under(filepath.Dir(attention.File()))
	switch entry.Agent {
	case "codex":
		if entry.Profile != "codex" || (!under(filepath.Join(home, ".codex", "sessions")) && !fixture) {
			return errors.New("Codex transcript is outside its profile")
		}
		cwd, subagent := codexRolloutMeta(entry.Path)
		if cwd != entry.Cwd || subagent || codexIDFromRollout(entry.Path) != entry.ID {
			return errors.New("Codex conversation identity changed")
		}
	case "grok":
		if entry.Profile != "grok" || !under(filepath.Join(home, ".grok", "sessions")) ||
			filepath.Base(filepath.Dir(entry.Path)) != entry.ID {
			return errors.New("Grok conversation identity changed")
		}
	case "claude":
		root := filepath.Join(home, ".claude", "projects")
		switch entry.Profile {
		case "claude_kimi":
			root = filepath.Join(home, ".config", "claude-profiles", "kimi-home", "projects")
		case "claude_sub2api":
			root = filepath.Join(home, ".config", "claude-profiles", "home", "projects")
		case "claude":
		default:
			return errors.New("unknown Claude profile")
		}
		if !under(root) || strings.TrimSuffix(filepath.Base(entry.Path), ".jsonl") != entry.ID || transcriptCwd(entry.Path) != entry.Cwd {
			return errors.New("Claude conversation identity changed")
		}
	case "agy":
		if entry.Profile != "agy" || !under(filepath.Join(home, ".gemini", "antigravity-cli", "brain")) {
			return errors.New("Agy transcript is outside its profile")
		}
		if path, agent := findTranscript(entry.ID); path != entry.Path || agent != "agy" {
			return errors.New("Agy conversation identity changed")
		}
	default:
		return fmt.Errorf("unsupported agent %q", entry.Agent)
	}
	return nil
}
