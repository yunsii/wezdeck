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
