package main

// A file link to an image the session itself Read, outside its allowed roots
// (a Claude scratchpad under /tmp, say): `session.file` answers with the copy
// embedded in the transcript instead of refusing. No new disk scope: only an
// exact path a Read call of this session named, and the bytes come from the
// transcript, so the link still opens after /tmp is cleaned. Log scope
// `transcript_image`.

import (
	"errors"
	"path/filepath"
	"strconv"
	"strings"
)

// sessionFileFallbackErr: the refusals a transcript copy may stand in for.
func sessionFileFallbackErr(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "outside this session's allowed scope") || msg == "file not found"
}

// transcriptImageForPath finds the newest Read of target in the session's
// Claude transcript that returned an image and decodes that image.
func transcriptImageForPath(id, rawPath, home string) ([]byte, string, string, error) {
	cleanPath, _, _, err := parseFileRequestPath(rawPath)
	if err != nil {
		return nil, "", "", err
	}
	target := cleanPath
	if home != "" && strings.HasPrefix(target, "~/") {
		target = filepath.Join(home, strings.TrimPrefix(target, "~"))
	}
	if !filepath.IsAbs(target) {
		return nil, "", "", errors.New("not an absolute path")
	}
	target = filepath.Clean(target)
	if m := imageMime(target); m == "" || m == "image/svg+xml" {
		return nil, "", "", errors.New("not a raster image")
	}
	path, agent := findTranscript(id)
	if path == "" || agent != "claude" {
		return nil, "", "", errors.New("transcript not found")
	}
	data, mime, err := transcriptReadImage(path, target)
	return data, mime, target, err
}

// transcriptReadImage: the image the newest Read of target returned, through
// the parser's refs (chatMessage.Images) and transcriptImage.
func transcriptReadImage(path, target string) ([]byte, string, error) {
	t, err := loadTranscript(path, "claude")
	if err != nil {
		return nil, "", err
	}
	ref := ""
	transcriptsMu.Lock()
	for i := len(t.messages) - 1; i >= 0; i-- {
		m := t.messages[i]
		if m.Role == "tool" && m.Tool == "Read" && len(m.Images) > 0 && m.File != "" && filepath.Clean(m.File) == target {
			ref = m.Images[0]
			break
		}
	}
	transcriptsMu.Unlock()
	sub := imageRefPattern.FindStringSubmatch(ref)
	if sub == nil {
		return nil, "", errors.New("no Read of this image in the transcript")
	}
	lineOff, _ := strconv.ParseInt(sub[1], 10, 64)
	nth, _ := strconv.Atoi(sub[2])
	return transcriptImage(path, lineOff, nth)
}

// transcriptImageReply: session.file's first answer for a transcript copy
// (kind image, no content; the bytes follow with raw: true).
func transcriptImageReply(target, mime string, size int) *sessionFileReply {
	return &sessionFileReply{
		V: 1, OK: true, Path: target, Name: filepath.Base(target), Kind: "image",
		Mime: mime, Size: int64(size), scope: "transcript_image",
	}
}
