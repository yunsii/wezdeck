package main

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReadSessionFileImages(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	png := append([]byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"), bytes.Repeat([]byte{0, 1, 2}, 30000)...)
	if err := os.WriteFile(filepath.Join(tmp, "icon.png"), png, 0o644); err != nil {
		t.Fatal(err)
	}
	svg := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`
	if err := os.WriteFile(filepath.Join(tmp, "icon.svg"), []byte(svg), 0o644); err != nil {
		t.Fatal(err)
	}

	// a raster image: kind image, no content (was refused as binary)
	res, err := readSessionFile("sid-1", filepath.Join(tmp, "icon.png"), 0, 0, tmp, tmp, home)
	if err != nil {
		t.Fatalf("png read failed: %v", err)
	}
	if res.Kind != "image" || res.Mime != "image/png" || res.Content != "" || res.Size != int64(len(png)) {
		t.Fatalf("png reply: kind=%s mime=%s content=%d size=%d", res.Kind, res.Mime, len(res.Content), res.Size)
	}

	// an SVG: kind image with its text, so the source stays readable
	res, err = readSessionFile("sid-1", filepath.Join(tmp, "icon.svg"), 0, 0, tmp, tmp, home)
	if err != nil {
		t.Fatalf("svg read failed: %v", err)
	}
	if res.Kind != "image" || res.Mime != "image/svg+xml" || !strings.Contains(res.Content, "<svg") {
		t.Fatalf("svg reply: kind=%s mime=%s content=%q", res.Kind, res.Mime, res.Content)
	}

	// raw: the bytes come back whole, chunk by chunk
	var got []byte
	for offset := int64(0); ; {
		chunk, err := readSessionFileRaw("sid-1", filepath.Join(tmp, "icon.png"), offset, tmp, tmp, home)
		if err != nil {
			t.Fatalf("raw chunk at %d: %v", offset, err)
		}
		m := chunk.(map[string]any)
		part, _ := base64.StdEncoding.DecodeString(m["data"].(string))
		got = append(got, part...)
		offset += int64(len(part))
		if len(part) == 0 || offset >= m["size"].(int64) {
			break
		}
	}
	if !bytes.Equal(got, png) {
		t.Fatalf("raw bytes differ: got %d want %d", len(got), len(png))
	}

	// raw is for images only, and keeps the same scope
	if err := os.WriteFile(filepath.Join(tmp, "notes.md"), []byte("# hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readSessionFileRaw("sid-1", filepath.Join(tmp, "notes.md"), 0, tmp, tmp, home); err == nil {
		t.Fatal("raw read of a non-image should fail")
	}
	outside := filepath.Join(t.TempDir(), "x.png")
	if err := os.WriteFile(outside, png, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readSessionFileRaw("sid-1", outside, 0, tmp, tmp, home); err == nil {
		t.Fatal("raw read outside the session's roots should fail")
	}

	// too large to preview
	big := filepath.Join(tmp, "big.png")
	if err := os.WriteFile(big, bytes.Repeat([]byte{0}, sessionFileImageMaxBytes+1), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readSessionFile("sid-1", big, 0, 0, tmp, tmp, home); err == nil {
		t.Fatal("an image over the cap should be refused")
	}
}
