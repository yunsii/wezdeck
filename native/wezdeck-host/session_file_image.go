package main

// Images in `session.file` (header of session_file.go): the console's file
// viewer shows them instead of refusing a binary file or printing an SVG's
// XML. A raster image's first answer carries no content; the page then reads
// its bytes with `raw: true` from offset 0, 48 KB a chunk (serveImage, as
// `upload.get` / `session.image` do), every chunk resolved and checked again.

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// sessionFileImageMaxBytes bounds a previewed image: icons, screenshots and
// diagrams, not photo libraries — 4 MB is ~85 chunks over the relay.
const sessionFileImageMaxBytes = 4 << 20

var imageMimeByExt = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
}

func imageMime(path string) string {
	return imageMimeByExt[strings.ToLower(filepath.Ext(path))]
}

func rasterFileReply(r *resolvedSessionFile, mime string) (*sessionFileReply, error) {
	if r.info.Size() > sessionFileImageMaxBytes {
		return nil, errors.New("image too large to preview")
	}
	return &sessionFileReply{
		V: 1, OK: true, Path: r.path, RelPath: r.relPath,
		Name: filepath.Base(r.path), Kind: "image", Mime: mime,
		Size: r.info.Size(), Mtime: r.info.ModTime().UnixMilli(), scope: r.scope,
	}, nil
}

// readSessionFileRaw answers one chunk of an image file's bytes.
func readSessionFileRaw(id, rawPath string, offset int64, cwd, repoRoot, home string) (any, error) {
	r, err := resolveSessionFile(id, rawPath, 0, 0, cwd, repoRoot, home)
	if err != nil {
		return nil, err
	}
	mime := imageMime(r.path)
	if mime == "" {
		return nil, errors.New("not an image")
	}
	if r.info.Size() > sessionFileImageMaxBytes {
		return nil, errors.New("image too large to preview")
	}
	f, err := os.Open(r.path)
	if err != nil {
		return nil, errors.New("cannot open file")
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, sessionFileImageMaxBytes+1))
	if err != nil {
		return nil, errors.New("cannot read file")
	}
	if mime == "image/svg+xml" {
		// the same redaction the text answer had
		text, _ := redactFileSecrets(string(data))
		data = []byte(text)
	}
	return serveImage(data, mime, offset)
}
