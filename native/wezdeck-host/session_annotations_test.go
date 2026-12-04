package main

import (
	"reflect"
	"strconv"
	"strings"
	"testing"
)

func TestSessionTagsNormalizeAndPersist(t *testing.T) {
	useTempSessionStore(t)
	tags, err := normalizeSessionTags([]string{" 待跟进 ", "待跟进", "待验证"})
	if err != nil || !reflect.DeepEqual(tags, []string{"待跟进", "待验证"}) {
		t.Fatalf("normalize: tags=%v err=%v", tags, err)
	}
	if _, err := normalizeSessionTags([]string{strings.Repeat("a", 25)}); err == nil {
		t.Fatal("long tag accepted")
	}
	if _, err := normalizeSessionTags([]string{"one\ntwo"}); err == nil {
		t.Fatal("control character accepted")
	}
	if _, err := normalizeSessionTags([]string{"1", "2", "3", "4", "5", "6", "7", "8", "9"}); err == nil {
		t.Fatal("too many tags accepted")
	}
	if _, err := updateSessionAnnotation("s1", func(value *sessionAnnotation) {
		value.Tags, value.FollowUp = tags, "等接口确认"
	}); err != nil {
		t.Fatal(err)
	}
	stored := storeAnnotations(currentSessionStore())
	if !reflect.DeepEqual(stored["s1"].Tags, tags) || stored["s1"].FollowUp != "等接口确认" {
		t.Fatalf("persist: %v", stored)
	}
}

// Tags live on the session: a pending id resolving and a later /new keep
// them on whichever chat is current.
func TestSessionTagsFollowTheSessionsCurrentChat(t *testing.T) {
	useTempSessionStore(t)
	pending := "pending-00000000-0000-4000-8000-000000000001"
	bindLiveChats([]chatObservation{{AgentID: pending, Pane: paneA, Worktree: "/wt/a"}})
	if _, err := updateSessionAnnotation(pending, func(value *sessionAnnotation) {
		value.Tags, value.FollowUp = []string{"待跟进"}, "下周复查"
	}); err != nil {
		t.Fatal(err)
	}
	bindLiveChats([]chatObservation{{AgentID: "real", Pane: paneA, Worktree: "/wt/a"}})
	if a := storeAnnotations(currentSessionStore()); len(a) != 1 || a["real"].FollowUp != "下周复查" {
		t.Fatalf("pending resolved: %v", a)
	}
	bindLiveChats([]chatObservation{{AgentID: "restart", Prev: "real", Pane: paneA, Worktree: "/wt/a"}})
	if a := storeAnnotations(currentSessionStore()); len(a) != 1 || !reflect.DeepEqual(a["restart"].Tags, []string{"待跟进"}) {
		t.Fatalf("next chat: %v", a)
	}
}

func TestSessionAnnotationUpdatesPreserveOtherField(t *testing.T) {
	useTempSessionStore(t)
	_, err := updateSessionAnnotation("s1", func(value *sessionAnnotation) {
		value.Tags = []string{"待跟进"}
	})
	if err != nil {
		t.Fatal(err)
	}
	value, err := updateSessionAnnotation("s1", func(value *sessionAnnotation) {
		value.FollowUp = "等接口确认"
	})
	if err != nil || len(value.Tags) != 1 || value.FollowUp != "等接口确认" {
		t.Fatalf("note update: value=%+v err=%v", value, err)
	}
	value, err = updateSessionAnnotation("s1", func(value *sessionAnnotation) {
		value.Tags = nil
	})
	if err != nil || len(value.Tags) != 0 || value.FollowUp != "等接口确认" {
		t.Fatalf("tag clear: value=%+v err=%v", value, err)
	}
}

// A tag colour is one per tag for every session; "" resets it, an unknown
// colour or a bad tag is refused.
func TestSessionTagColorSetAndReset(t *testing.T) {
	useTempSessionStore(t)
	set := func(tag, color string) (map[string]string, error) {
		reply, err := writeSessionTagColor([]byte(`{"tag":` + strconv.Quote(tag) + `,"color":` + strconv.Quote(color) + `}`))
		if err != nil {
			return nil, err
		}
		return reply.(map[string]any)["tag_colors"].(map[string]string), nil
	}
	if colors, err := set(" 待跟进 ", "amber"); err != nil || colors["待跟进"] != "amber" {
		t.Fatalf("set: %v %v", colors, err)
	}
	if got := tagColorsOf(currentSessionStore()); got["待跟进"] != "amber" {
		t.Fatalf("persist: %v", got)
	}
	if colors, err := set("待跟进", ""); err != nil || len(colors) != 0 {
		t.Fatalf("reset: %v %v", colors, err)
	}
	if _, err := set("x", "orange"); err == nil {
		t.Fatal("unknown colour accepted")
	}
	if _, err := set("", "blue"); err == nil {
		t.Fatal("empty tag accepted")
	}
	if _, err := writeSessionTagColor([]byte(`{"tag":"x"}`)); err == nil {
		t.Fatal("missing colour accepted")
	}
}

// Renaming a tag renames it on every session (merging into a tag the
// session already has) and moves its colour; deleting removes both.
func TestSessionTagManageRenameAndDelete(t *testing.T) {
	useTempSessionStore(t)
	for id, tags := range map[string][]string{"s1": {"待跟进", "阻塞"}, "s2": {"复查", "待跟进"}} {
		if _, err := updateSessionAnnotation(id, func(value *sessionAnnotation) { value.Tags = tags }); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := writeSessionTagColor([]byte(`{"tag":"待跟进","color":"amber"}`)); err != nil {
		t.Fatal(err)
	}
	reply, err := manageSessionTag([]byte(`{"tag":"待跟进","action":"rename","to":"复查"}`))
	if err != nil || reply.(map[string]any)["sessions"] != 2 {
		t.Fatalf("rename: %v %v", reply, err)
	}
	stored := storeAnnotations(currentSessionStore())
	if !reflect.DeepEqual(stored["s1"].Tags, []string{"复查", "阻塞"}) || !reflect.DeepEqual(stored["s2"].Tags, []string{"复查"}) {
		t.Fatalf("rename tags: %v", stored)
	}
	if got := tagColorsOf(currentSessionStore()); got["复查"] != "amber" || got["待跟进"] != "" {
		t.Fatalf("rename colour: %v", got)
	}
	if _, err := manageSessionTag([]byte(`{"tag":"复查","action":"delete"}`)); err != nil {
		t.Fatal(err)
	}
	stored = storeAnnotations(currentSessionStore())
	if !reflect.DeepEqual(stored["s1"].Tags, []string{"阻塞"}) || len(stored["s2"].Tags) != 0 {
		t.Fatalf("delete tags: %v", stored)
	}
	if got := tagColorsOf(currentSessionStore()); len(got) != 0 {
		t.Fatalf("delete colour: %v", got)
	}
	for _, bad := range []string{`{"tag":"x","action":"drop"}`, `{"tag":"x","action":"rename","to":""}`, `{"tag":"","action":"delete"}`} {
		if _, err := manageSessionTag([]byte(bad)); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
}

// A tag's 收件箱 flag is set and cleared, follows a rename and goes with a
// delete.
func TestSessionTagInboxFlag(t *testing.T) {
	useTempSessionStore(t)
	if _, err := updateSessionAnnotation("s1", func(value *sessionAnnotation) { value.Tags = []string{"待跟进"} }); err != nil {
		t.Fatal(err)
	}
	inbox := func(args string) []string {
		reply, err := manageSessionTag([]byte(args))
		if err != nil {
			t.Fatalf("%s: %v", args, err)
		}
		return reply.(map[string]any)["inbox_tags"].([]string)
	}
	if got := inbox(`{"tag":"待跟进","action":"inbox","inbox":true}`); !reflect.DeepEqual(got, []string{"待跟进"}) {
		t.Fatalf("on: %v", got)
	}
	if got := inbox(`{"tag":"待跟进","action":"inbox","inbox":true}`); len(got) != 1 {
		t.Fatalf("twice: %v", got)
	}
	if got := inbox(`{"tag":"待跟进","action":"rename","to":"跟进"}`); !reflect.DeepEqual(got, []string{"跟进"}) {
		t.Fatalf("rename: %v", got)
	}
	if got := inboxTagsOf(currentSessionStore()); !reflect.DeepEqual(got, []string{"跟进"}) {
		t.Fatalf("persist: %v", got)
	}
	if got := inbox(`{"tag":"跟进","action":"delete"}`); len(got) != 0 {
		t.Fatalf("delete: %v", got)
	}
	if got := inbox(`{"tag":"x","action":"inbox","inbox":true}`); !reflect.DeepEqual(got, []string{"x"}) {
		t.Fatalf("on x: %v", got)
	}
	if got := inbox(`{"tag":"x","action":"inbox","inbox":false}`); len(got) != 0 {
		t.Fatalf("off: %v", got)
	}
	if _, err := manageSessionTag([]byte(`{"tag":"x","action":"inbox"}`)); err == nil {
		t.Fatal("inbox without a value accepted")
	}
}
