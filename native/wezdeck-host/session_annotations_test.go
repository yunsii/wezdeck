package main

import (
	"reflect"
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
