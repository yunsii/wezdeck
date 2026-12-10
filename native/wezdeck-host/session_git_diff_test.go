package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A checkout with one file in each state the drawer lists.
func gitDiffFixture(t *testing.T) (string, []gitFile) {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init", "-q", "-b", "main")
	runGit(t, dir, "config", "user.email", "t@example.com")
	runGit(t, dir, "config", "user.name", "t")
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("a.go", "package a\n\nfunc A() int { return 1 }\n")
	write("b.md", "one\ntwo\n")
	write("中文.txt", "旧\n")
	write("bin.dat", "x\x00y")
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-q", "-m", "init")
	write("a.go", "package a\n\nfunc A() int { return 2 }\n") // staged
	runGit(t, dir, "add", "a.go")
	write("b.md", "one\ntwo\nthree\n") // modified
	write("中文.txt", "新\n")
	write("bin.dat", "x\x00z")
	write("new.ts", "export const x = 1\nexport const y = 2\n") // untracked
	d, err := checkoutStatus(dir)
	if err != nil {
		t.Fatal(err)
	}
	return dir, d.Files
}

func TestFileDiffStates(t *testing.T) {
	dir, files := gitDiffFixture(t)

	staged, err := fileDiff(dir, files, "a.go", "staged")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(staged.Patch, "@@ ") || staged.Additions != 1 || staged.Deletions != 1 {
		t.Fatalf("staged: %+v", staged)
	}
	if !strings.Contains(staged.Patch, "+func A() int { return 2 }") {
		t.Fatalf("staged patch: %q", staged.Patch)
	}

	modified, err := fileDiff(dir, files, "b.md", "modified")
	if err != nil || modified.Additions != 1 || modified.Deletions != 0 {
		t.Fatalf("modified: %+v %v", modified, err)
	}

	// a non-ASCII name comes back unquoted and diffs
	cjk, err := fileDiff(dir, files, "中文.txt", "modified")
	if err != nil || !strings.Contains(cjk.Patch, "+新") {
		t.Fatalf("cjk: %+v %v", cjk, err)
	}

	untracked, err := fileDiff(dir, files, "new.ts", "untracked")
	if err != nil || untracked.Additions != 2 || !strings.HasPrefix(untracked.Patch, "@@ -0,0 +1,2 @@") {
		t.Fatalf("untracked: %+v %v", untracked, err)
	}

	bin, err := fileDiff(dir, files, "bin.dat", "modified")
	if err != nil || !bin.Binary || bin.Patch != "" {
		t.Fatalf("binary: %+v %v", bin, err)
	}
}

func TestFileDiffRefusesUnlistedPaths(t *testing.T) {
	dir, files := gitDiffFixture(t)
	for _, c := range []struct{ path, state string }{
		{"../outside", "modified"},
		{"/etc/passwd", "untracked"},
		{"a.go", "modified"}, // staged only: the state must match too
		{"README", "untracked"},
	} {
		if _, err := fileDiff(dir, files, c.path, c.state); err == nil {
			t.Fatalf("%s %s: read", c.path, c.state)
		}
	}
}

func TestFileDiffConflictIsPlainHunks(t *testing.T) {
	dir := t.TempDir()
	runGit(t, dir, "init", "-q", "-b", "main")
	runGit(t, dir, "config", "user.email", "t@example.com")
	runGit(t, dir, "config", "user.name", "t")
	f := filepath.Join(dir, "c.txt")
	os.WriteFile(f, []byte("base\n"), 0o644)
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-q", "-m", "base")
	runGit(t, dir, "checkout", "-q", "-b", "other")
	os.WriteFile(f, []byte("theirs\n"), 0o644)
	runGit(t, dir, "commit", "-qam", "theirs")
	runGit(t, dir, "checkout", "-q", "main")
	os.WriteFile(f, []byte("ours\n"), 0o644)
	runGit(t, dir, "commit", "-qam", "ours")
	// conflicts: exits non-zero, so not through runGit
	exec.Command("git", "-C", dir, "merge", "-q", "other").Run()
	d, err := checkoutStatus(dir)
	if err != nil {
		t.Fatal(err)
	}
	out, err := fileDiff(dir, d.Files, "c.txt", "conflict")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(out.Patch, "@@ ") || !strings.Contains(out.Patch, "+<<<<<<< HEAD") {
		t.Fatalf("conflict patch: %q", out.Patch)
	}
}

func TestCountDiffLines(t *testing.T) {
	add, del := countDiffLines("@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n+more\n\\ No newline at end of file")
	if add != 2 || del != 1 {
		t.Fatalf("%d %d", add, del)
	}
}

func TestCommitDetail(t *testing.T) {
	dir, _ := gitDiffFixture(t)
	runGit(t, dir, "add", "-A")
	os.WriteFile(filepath.Join(dir, ".env"), []byte("API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n"), 0o644)
	runGit(t, dir, "add", "-f", ".env")
	runGit(t, dir, "rm", "-q", "--cached", "bin.dat")
	runGit(t, dir, "commit", "-q", "-m", "second\n\nwhy it changed")
	sha := runGit(t, dir, "rev-parse", "--short", "HEAD")
	d, err := commitDetail(dir, sha)
	if err != nil {
		t.Fatal(err)
	}
	if d.Subject != "second" || d.Body != "why it changed" || d.Author != "t" {
		t.Fatalf("head: %+v", d)
	}
	by := map[string]gitCommitFile{}
	for _, f := range d.Files {
		by[f.Path] = f
	}
	if f := by["a.go"]; f.Status != "M" || f.Additions != 1 || !strings.HasPrefix(f.Patch, "@@ ") {
		t.Fatalf("a.go: %+v", f)
	}
	if f := by["new.ts"]; f.Status != "A" || f.Additions != 2 {
		t.Fatalf("new.ts: %+v", f)
	}
	if f := by["bin.dat"]; f.Status != "D" || !f.Binary || f.Patch != "" {
		t.Fatalf("bin.dat: %+v", f)
	}
	if f := by["中文.txt"]; !strings.Contains(f.Patch, "+新") {
		t.Fatalf("cjk: %+v", f)
	}
	if f := by[".env"]; strings.Contains(f.Patch, "sk-ant-api03") {
		t.Fatalf("secret leaked: %q", f.Patch)
	}
	if _, err := commitDetail(dir, "deadbeef"); err == nil {
		t.Fatal("an unknown sha read")
	}
	if gitSHAPattern.MatchString("HEAD~1") || gitSHAPattern.MatchString("--output=x") {
		t.Fatal("sha pattern lets refs or flags through")
	}
}
