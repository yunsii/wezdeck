package proc

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCwdsFailsWhenProcUnreadable(t *testing.T) {
	old := Root
	t.Cleanup(func() { Root = old })

	Root = filepath.Join(t.TempDir(), "missing")
	if _, err := Cwds(); err == nil {
		t.Fatal("missing proc root must be an error")
	}

	empty := t.TempDir()
	if err := os.MkdirAll(filepath.Join(empty, "self"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/", filepath.Join(empty, "self", "cwd")); err != nil {
		t.Fatal(err)
	}
	Root = empty
	if _, err := Cwds(); err == nil {
		t.Fatal("empty process table must be an error")
	}

	if err := os.MkdirAll(filepath.Join(empty, "42"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/work", filepath.Join(empty, "42", "cwd")); err != nil {
		t.Fatal(err)
	}
	got, err := Cwds()
	if err != nil || len(got) != 1 || got[0] != "/work" {
		t.Fatalf("Cwds = %v, %v", got, err)
	}
}
