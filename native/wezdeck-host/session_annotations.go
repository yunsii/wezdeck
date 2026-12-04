package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/attention"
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

func writeSessionTags(args json.RawMessage) (any, error) {
	var input struct {
		ID   string   `json:"id"`
		Tags []string `json:"tags"`
	}
	if json.Unmarshal(args, &input) != nil || !attention.SessionIDPattern.MatchString(input.ID) || input.Tags == nil {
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
	if json.Unmarshal(args, &input) != nil || !attention.SessionIDPattern.MatchString(input.ID) || input.FollowUp == nil {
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
	for _, card := range list.(map[string]any)["sessions"].([]sessionCard) {
		if card.ID == id && card.TicketID == "" {
			value, err := updateSessionAnnotation(id, update)
			if err != nil {
				return nil, err
			}
			hostlog.Logf(event, "outcome=updated id=%s size=%d", id, size)
			return map[string]any{"ok": true, "id": id, "tags": value.Tags, "follow_up": value.FollowUp}, nil
		}
	}
	return nil, errors.New("session annotation: session is no longer in the list")
}

// updateSessionAnnotation edits the tags / note of the session holding chat
// id (session_store.go).
func updateSessionAnnotation(id string, update func(*sessionAnnotation)) (sessionAnnotation, error) {
	var value sessionAnnotation
	_, err := updateSessionStore(func(s *sessionStore, now int64) bool {
		ws := sessionForAgent(s, id, now)
		value = sessionAnnotation{Tags: ws.Tags, FollowUp: ws.FollowUp}
		update(&value)
		ws.Tags, ws.FollowUp = value.Tags, value.FollowUp
		return true
	})
	return value, err
}

// sessionTagColors are the colours a user tag may take (the web's
// .user-tag[data-color]); no entry = the neutral default.
var sessionTagColors = map[string]bool{
	"blue": true, "green": true, "amber": true, "red": true,
	"violet": true, "teal": true, "pink": true,
}

func tagColorsOf(s *sessionStore) map[string]string {
	if s == nil || s.TagColors == nil {
		return map[string]string{}
	}
	return s.TagColors
}

// writeSessionTagColor sets one tag's colour for every session ("" resets
// it to neutral). Logged as session_tag_color with the colour, never the
// tag text.
func writeSessionTagColor(args json.RawMessage) (any, error) {
	var input struct {
		Tag   string  `json:"tag"`
		Color *string `json:"color"`
	}
	if json.Unmarshal(args, &input) != nil || input.Color == nil {
		return nil, errors.New("session.tag_color.update: bad arguments")
	}
	tags, err := normalizeSessionTags([]string{input.Tag})
	if err != nil || len(tags) != 1 {
		return nil, errors.New("session.tag_color.update: invalid tag")
	}
	color := *input.Color
	if color != "" && !sessionTagColors[color] {
		return nil, errors.New("session.tag_color.update: unknown colour")
	}
	var colors map[string]string
	_, err = updateSessionStore(func(s *sessionStore, _ int64) bool {
		if s.TagColors == nil {
			s.TagColors = map[string]string{}
		}
		if color == "" {
			delete(s.TagColors, tags[0])
		} else {
			s.TagColors[tags[0]] = color
		}
		colors = map[string]string{}
		for tag, value := range s.TagColors {
			colors[tag] = value
		}
		return true
	})
	if err != nil {
		return nil, err
	}
	hostlog.Logf("session_tag_color", "outcome=updated color=%q colored=%d", color, len(colors))
	return map[string]any{"ok": true, "tag_colors": colors}, nil
}

func inboxTagsOf(s *sessionStore) []string {
	if s == nil || s.InboxTags == nil {
		return []string{}
	}
	return s.InboxTags
}

// manageSessionTag renames or deletes one user tag on every session, or
// sets whether its sessions show in the web 收件箱 (the web's tag panel,
// session-tag-filter.tsx); its colour and inbox flag move with a rename and
// go with a delete. A rename onto a tag a session already has merges the
// two. Logged as session_tag_manage with counts, never the tag text.
func manageSessionTag(args json.RawMessage) (any, error) {
	var input struct {
		Tag    string `json:"tag"`
		Action string `json:"action"`
		To     string `json:"to"`
		Inbox  *bool  `json:"inbox"`
	}
	if json.Unmarshal(args, &input) != nil || (input.Action != "rename" && input.Action != "delete" && input.Action != "inbox") || (input.Action == "inbox" && input.Inbox == nil) {
		return nil, errors.New("session.tag.manage: bad arguments")
	}
	if input.Action == "inbox" {
		return setInboxTag(input.Tag, *input.Inbox)
	}
	from, err := normalizeSessionTags([]string{input.Tag})
	if err != nil || len(from) != 1 {
		return nil, errors.New("session.tag.manage: invalid tag")
	}
	to := ""
	if input.Action == "rename" {
		next, err := normalizeSessionTags([]string{input.To})
		if err != nil || len(next) != 1 {
			return nil, errors.New("session.tag.manage: invalid new name")
		}
		to = next[0]
	}
	touched := 0
	var colors map[string]string
	var inbox []string
	_, err = updateSessionStore(func(s *sessionStore, _ int64) bool {
		for _, ws := range s.Sessions {
			if ws == nil || !containsString(ws.Tags, from[0]) {
				continue
			}
			touched++
			next := make([]string, 0, len(ws.Tags))
			for _, tag := range ws.Tags {
				if tag == from[0] {
					tag = to
				}
				if tag != "" && !containsString(next, tag) {
					next = append(next, tag)
				}
			}
			ws.Tags = next
		}
		if color, ok := s.TagColors[from[0]]; ok {
			delete(s.TagColors, from[0])
			if to != "" {
				if _, taken := s.TagColors[to]; !taken {
					s.TagColors[to] = color
				}
			}
		}
		if containsString(s.InboxTags, from[0]) {
			s.InboxTags = withoutString(s.InboxTags, from[0])
			if to != "" && !containsString(s.InboxTags, to) {
				s.InboxTags = append(s.InboxTags, to)
			}
		}
		colors = map[string]string{}
		for tag, value := range s.TagColors {
			colors[tag] = value
		}
		inbox = append([]string{}, s.InboxTags...)
		return true
	})
	if err != nil {
		return nil, err
	}
	hostlog.Logf("session_tag_manage", "outcome=%s sessions=%d", input.Action, touched)
	return map[string]any{"ok": true, "sessions": touched, "tag_colors": colors, "inbox_tags": inbox}, nil
}

// setInboxTag adds or removes one tag from the 收件箱 set.
func setInboxTag(raw string, on bool) (any, error) {
	tags, err := normalizeSessionTags([]string{raw})
	if err != nil || len(tags) != 1 {
		return nil, errors.New("session.tag.manage: invalid tag")
	}
	var inbox []string
	_, err = updateSessionStore(func(s *sessionStore, _ int64) bool {
		s.InboxTags = withoutString(s.InboxTags, tags[0])
		if on {
			s.InboxTags = append(s.InboxTags, tags[0])
		}
		inbox = append([]string{}, s.InboxTags...)
		return true
	})
	if err != nil {
		return nil, err
	}
	hostlog.Logf("session_tag_manage", "outcome=inbox on=%t inbox=%d", on, len(inbox))
	return map[string]any{"ok": true, "inbox_tags": inbox}, nil
}

func withoutString(list []string, value string) []string {
	out := make([]string, 0, len(list))
	for _, item := range list {
		if item != value {
			out = append(out, item)
		}
	}
	return out
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}
