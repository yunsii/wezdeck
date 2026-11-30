package main

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestSessionTagsNormalizeAndPersist(t *testing.T) {
	path := filepath.Join(t.TempDir(), "annotations.json")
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
	if err := saveSessionAnnotations(path, map[string]sessionAnnotation{"s1": {Tags: tags, FollowUp: "等接口确认"}}); err != nil {
		t.Fatal(err)
	}
	stored, err := readSessionAnnotations(path)
	if err != nil || !reflect.DeepEqual(stored["s1"].Tags, tags) || stored["s1"].FollowUp != "等接口确认" {
		t.Fatalf("persist: tags=%v err=%v", stored, err)
	}
}

func TestSessionTagsFollowPendingAndRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "annotations.json")
	pending := "pending-00000000-0000-4000-8000-000000000001"
	if err := saveSessionAnnotations(path, map[string]sessionAnnotation{pending: {Tags: []string{"待跟进"}, FollowUp: "下周复查"}}); err != nil {
		t.Fatal(err)
	}
	annotations, err := loadSessionAnnotationsForList(path, []sessionRedirect{{From: pending, To: "real"}})
	if err != nil || !reflect.DeepEqual(annotations["real"].Tags, []string{"待跟进"}) || annotations["real"].FollowUp != "下周复查" || len(annotations) != 1 {
		t.Fatalf("pending migration: annotations=%v err=%v", annotations, err)
	}
	if !moveSessionAnnotation(annotations, "real", "restart") || len(annotations) != 1 || annotations["restart"].FollowUp != "下周复查" {
		t.Fatalf("restart migration: annotations=%v", annotations)
	}
}

func TestSessionAnnotationUpdatesPreserveOtherField(t *testing.T) {
	path := filepath.Join(t.TempDir(), "annotations.json")
	_, err := updateSessionAnnotationAt(path, "s1", func(value *sessionAnnotation) {
		value.Tags = []string{"待跟进"}
	})
	if err != nil {
		t.Fatal(err)
	}
	value, err := updateSessionAnnotationAt(path, "s1", func(value *sessionAnnotation) {
		value.FollowUp = "等接口确认"
	})
	if err != nil || len(value.Tags) != 1 || value.FollowUp != "等接口确认" {
		t.Fatalf("note update: value=%+v err=%v", value, err)
	}
	value, err = updateSessionAnnotationAt(path, "s1", func(value *sessionAnnotation) {
		value.Tags = nil
	})
	if err != nil || len(value.Tags) != 0 || value.FollowUp != "等接口确认" {
		t.Fatalf("tag clear: value=%+v err=%v", value, err)
	}
}
