package tmux

import (
	"slices"
	"testing"
)

func TestCommandNamesTheSocket(t *testing.T) {
	if got := Command("/tmp/s", "list-panes", "-a").Args; !slices.Equal(got, []string{"tmux", "-S", "/tmp/s", "list-panes", "-a"}) {
		t.Fatalf("%q", got)
	}
	if got := Command("", "ls").Args; !slices.Equal(got, []string{"tmux", "ls"}) {
		t.Fatalf("%q", got)
	}
}
