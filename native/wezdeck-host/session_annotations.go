package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

const maxSessionTags = 8
const maxSessionTagLength = 24
const maxSessionFollowUpLength = 500

type sessionAnnotation struct {
	Tags     []string `json:"tags,omitempty"`
	FollowUp string   `json:"follow_up,omitempty"`
}

func sessionAnnotationsPath() string {
	if path := os.Getenv("WEZDECK_SESSION_ANNOTATIONS"); path != "" {
		return path
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezdeck", "session-annotations.json")
}

func readSessionAnnotations(path string) (map[string]sessionAnnotation, error) {
	body, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]sessionAnnotation{}, nil
	}
	if err != nil {
		return nil, err
	}
	var annotations map[string]sessionAnnotation
	if json.Unmarshal(body, &annotations) != nil || annotations == nil {
		return nil, errors.New("invalid session annotations")
	}
	return annotations, nil
}

func saveSessionAnnotations(path string, annotations map[string]sessionAnnotation) error {
	body, err := json.Marshal(annotations)
	if err != nil {
		return err
	}
	return writePrivateFile(path, append(body, '\n'))
}

func normalizeSessionTags(tags []string) ([]string, error) {
	seen := map[string]bool{}
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		tag := strings.TrimSpace(raw)
		if tag == "" {
			continue
		}
		if len([]rune(tag)) > maxSessionTagLength {
			return nil, fmt.Errorf("session.tags.update: tag exceeds %d characters", maxSessionTagLength)
		}
		if strings.IndexFunc(tag, unicode.IsControl) >= 0 {
			return nil, errors.New("session.tags.update: invalid tag")
		}
		if !seen[tag] {
			seen[tag] = true
			out = append(out, tag)
		}
	}
	if len(out) > maxSessionTags {
		return nil, fmt.Errorf("session.tags.update: at most %d tags", maxSessionTags)
	}
	return out, nil
}

func sessionAnnotationsForList(redirects []sessionRedirect) map[string]sessionAnnotation {
	annotations, err := loadSessionAnnotationsForList(sessionAnnotationsPath(), redirects)
	if err != nil {
		relayLogf("session_annotation", "outcome=read_failed err=%q", err)
		return map[string]sessionAnnotation{}
	}
	return annotations
}

func moveSessionAnnotation(annotations map[string]sessionAnnotation, from, to string) bool {
	value, ok := annotations[from]
	if !ok || from == to || !sessionIDPattern.MatchString(to) {
		return false
	}
	if _, exists := annotations[to]; !exists {
		annotations[to] = value
	}
	delete(annotations, from)
	return true
}

func loadSessionAnnotationsForList(path string, redirects []sessionRedirect) (map[string]sessionAnnotation, error) {
	needsMigration := false
	for _, redirect := range redirects {
		if pendingPinRedirect(redirect) {
			needsMigration = true
			break
		}
	}
	if !needsMigration {
		return readSessionAnnotations(path)
	}
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return nil, err
	}
	defer unlock()
	annotations, err := readSessionAnnotations(path)
	if err != nil {
		return nil, err
	}
	changed := false
	for _, redirect := range redirects {
		if pendingPinRedirect(redirect) && moveSessionAnnotation(annotations, redirect.From, redirect.To) {
			changed = true
		}
	}
	if changed {
		err = saveSessionAnnotations(path, annotations)
	}
	return annotations, err
}

func carrySessionAnnotation(from, to, reason string) {
	path := sessionAnnotationsPath()
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		relayLogf("session_annotation", "outcome=carry_failed reason=%s err=%q", reason, err)
		return
	}
	defer unlock()
	annotations, err := readSessionAnnotations(path)
	if err != nil {
		relayLogf("session_annotation", "outcome=carry_failed reason=%s err=%q", reason, err)
		return
	}
	if !moveSessionAnnotation(annotations, from, to) {
		return
	}
	if err := saveSessionAnnotations(path, annotations); err != nil {
		relayLogf("session_annotation", "outcome=carry_failed reason=%s err=%q", reason, err)
		return
	}
	relayLogf("session_annotation", "outcome=carried reason=%s from=%s to=%s", reason, from, to)
}

func writeSessionTags(args json.RawMessage) (any, error) {
	var input struct {
		ID   string   `json:"id"`
		Tags []string `json:"tags"`
	}
	if json.Unmarshal(args, &input) != nil || !sessionIDPattern.MatchString(input.ID) || input.Tags == nil {
		return nil, errors.New("session.tags.update: bad arguments")
	}
	tags, err := normalizeSessionTags(input.Tags)
	if err != nil {
		return nil, err
	}
	return writeSessionAnnotation(input.ID, func(value *sessionAnnotation) {
		value.Tags = tags
	}, "session_tag", len(tags))
}

func writeSessionFollowUp(args json.RawMessage) (any, error) {
	var input struct {
		ID       string  `json:"id"`
		FollowUp *string `json:"follow_up"`
	}
	if json.Unmarshal(args, &input) != nil || !sessionIDPattern.MatchString(input.ID) || input.FollowUp == nil {
		return nil, errors.New("session.follow_up.update: bad arguments")
	}
	note := strings.TrimSpace(*input.FollowUp)
	if len([]rune(note)) > maxSessionFollowUpLength || strings.IndexFunc(note, func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\t'
	}) >= 0 {
		return nil, errors.New("session.follow_up.update: invalid follow-up note")
	}
	return writeSessionAnnotation(input.ID, func(value *sessionAnnotation) {
		value.FollowUp = note
	}, "session_follow_up", len([]rune(note)))
}

func writeSessionAnnotation(id string, update func(*sessionAnnotation), event string, size int) (any, error) {
	list, err := listSessionsFor(true)
	if err != nil {
		return nil, err
	}
	result := list.(map[string]any)
	for _, redirect := range result["redirects"].([]sessionRedirect) {
		if redirect.From == id && pendingPinRedirect(redirect) {
			id = redirect.To
			break
		}
	}
	for _, card := range result["sessions"].([]sessionCard) {
		if card.ID == id && card.TicketID == "" {
			value, err := updateSessionAnnotationAt(sessionAnnotationsPath(), id, update)
			if err != nil {
				return nil, err
			}
			relayLogf(event, "outcome=updated id=%s size=%d", id, size)
			return map[string]any{"ok": true, "id": id, "tags": value.Tags, "follow_up": value.FollowUp}, nil
		}
	}
	return nil, errors.New("session annotation: session is no longer in the list")
}

func updateSessionAnnotationAt(path, id string, update func(*sessionAnnotation)) (sessionAnnotation, error) {
	unlock, err := lockPrivateStateFile(path)
	if err != nil {
		return sessionAnnotation{}, err
	}
	defer unlock()
	stored, err := readSessionAnnotations(path)
	if err != nil {
		return sessionAnnotation{}, err
	}
	value := stored[id]
	update(&value)
	if len(value.Tags) == 0 && value.FollowUp == "" {
		delete(stored, id)
	} else {
		stored[id] = value
	}
	return value, saveSessionAnnotations(path, stored)
}
