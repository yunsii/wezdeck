package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func chunkArgs(id string, seq, total int, mime string, data []byte) json.RawMessage {
	b, _ := json.Marshal(map[string]any{
		"upload": id, "seq": seq, "total": total, "mime": mime,
		"data": base64.StdEncoding.EncodeToString(data),
	})
	return b
}

func TestUploadChunksAssembleOutOfOrder(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_REMOTE_UPLOADS", dir)
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 100)...)
	id := "0123abcd-0000-4000-8000-000000000001"
	if r, err := uploadChunk(chunkArgs(id, 1, 2, "image/png", png[50:])); err != nil || r.(map[string]any)["received"] != 1 {
		t.Fatalf("first chunk: %v %v", r, err)
	}
	r, err := uploadChunk(chunkArgs(id, 0, 2, "image/png", png[:50]))
	if err != nil {
		t.Fatal(err)
	}
	name := r.(map[string]any)["name"].(string)
	if !strings.HasPrefix(name, "img-") || !strings.HasSuffix(name, ".png") {
		t.Fatalf("name %q", name)
	}
	got, _ := os.ReadFile(filepath.Join(dir, name))
	if string(got) != string(png) {
		t.Fatalf("assembled file differs (%d bytes)", len(got))
	}

	note, err := attachmentNote([]string{name})
	if err != nil || !strings.Contains(note, "图片1: "+filepath.Join(dir, name)) {
		t.Fatalf("note %q %v", note, err)
	}
}

func TestUploadRejectsBadInput(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_REMOTE_UPLOADS", dir)
	id := "0123abcd-0000-4000-8000-000000000002"
	if _, err := uploadChunk(chunkArgs(id, 0, 1, "image/png", []byte("not a png at all"))); err == nil {
		t.Fatal("content not matching its type must be refused")
	}
	if _, err := uploadChunk(chunkArgs(id, 0, 1, "text/html", []byte("<b>"))); err == nil {
		t.Fatal("unsupported type must be refused")
	}
	if _, err := uploadChunk(chunkArgs("../../etc", 0, 1, "image/png", []byte("x"))); err == nil {
		t.Fatal("bad upload id must be refused")
	}
	if _, err := uploadChunk(chunkArgs(id, 0, 1, "image/png", make([]byte, uploadChunkMax+1))); err == nil {
		t.Fatal("oversized chunk must be refused")
	}
	for _, bad := range []string{"../x.png", "/etc/passwd", "img-missing.png"} {
		if _, err := attachmentNote([]string{bad}); err == nil {
			t.Fatalf("attachment %q must be refused", bad)
		}
	}
}

func TestUploadDiagnosticsAndPrune(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_REMOTE_UPLOADS", dir)
	old := filepath.Join(dir, "img-20200101-000000-aaaaaaaa.png")
	_ = os.WriteFile(old, []byte("x"), 0o600)
	past := time.Now().Add(-31 * 24 * time.Hour)
	_ = os.Chtimes(old, past, past)

	r, err := uploadChunk(chunkArgs("0123abcd-0000-4000-8000-000000000003", 0, 1, "application/json", []byte(`{"viewport":{"h":480}}`)))
	if err != nil {
		t.Fatal(err)
	}
	name := r.(map[string]any)["name"].(string)
	note, err := attachmentNote([]string{name})
	if err != nil || !strings.Contains(note, "客户端诊断: ") {
		t.Fatalf("note %q %v", note, err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("uploads older than 30 days must be pruned")
	}
}

// images are numbered in order ([图片N] in the text refers to them);
// a diagnostics file is not an image and takes no number
func TestAttachmentNoteNumbersImages(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_REMOTE_UPLOADS", dir)
	names := []string{"img-1-a.jpg", "diagnostics-1-b.json", "img-2-c.jpg"}
	for _, n := range names {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	note, err := attachmentNote(names)
	if err != nil {
		t.Fatal(err)
	}
	want := "[网页附件]\n- 图片1: " + filepath.Join(dir, names[0]) +
		"\n- 客户端诊断: " + filepath.Join(dir, names[1]) +
		"\n- 图片2: " + filepath.Join(dir, names[2])
	if note != want {
		t.Fatalf("note:\n%s\nwant:\n%s", note, want)
	}
}

func dataChunkArgs(id string, seq, total int, mime, filename string, data []byte) json.RawMessage {
	b, _ := json.Marshal(map[string]any{
		"upload": id, "seq": seq, "total": total, "mime": mime, "filename": filename,
		"data": base64.StdEncoding.EncodeToString(data),
	})
	return b
}

// A data file is typed by its name's extension, whatever MIME the phone
// sends; the bytes are stored as picked and the note says 文件N with the
// original name and size.
func TestUploadDataFileByExtension(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("WEZDECK_REMOTE_UPLOADS", dir)
	zip := append([]byte("PK\x03\x04"), make([]byte, 60)...)
	id := "0123abcd-0000-4000-8000-000000000101"
	if _, err := uploadChunk(dataChunkArgs(id, 1, 2, "", "导出 数据/../x.ZIP", zip[30:])); err != nil {
		t.Fatal(err)
	}
	r, err := uploadChunk(dataChunkArgs(id, 0, 2, "", "导出 数据/../x.ZIP", zip[:30]))
	if err != nil {
		t.Fatal(err)
	}
	zipName := r.(map[string]any)["name"].(string)
	if !strings.HasPrefix(zipName, "file-") || !strings.HasSuffix(zipName, "-x.zip") || strings.Contains(zipName, "/") {
		t.Fatalf("zip name %q", zipName)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, zipName)); string(got) != string(zip) {
		t.Fatal("zip bytes changed")
	}

	csv := []byte("date,steps\n2026-12-01,1000\n")
	r, err = uploadChunk(dataChunkArgs("0123abcd-0000-4000-8000-000000000102", 0, 1, "application/vnd.ms-excel", "步数 记录.csv", csv))
	if err != nil {
		t.Fatal(err)
	}
	csvName := r.(map[string]any)["name"].(string)
	if !strings.HasSuffix(csvName, "-步数_记录.csv") {
		t.Fatalf("csv name %q", csvName)
	}

	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 10)...)
	r, err = uploadChunk(chunkArgs("0123abcd-0000-4000-8000-000000000103", 0, 1, "image/png", png))
	if err != nil {
		t.Fatal(err)
	}
	imgName := r.(map[string]any)["name"].(string)

	note, err := attachmentNote([]string{zipName, imgName, csvName})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"- 文件1: " + filepath.Join(dir, zipName) + "（原名 x.zip，64 B）",
		"- 图片1: " + filepath.Join(dir, imgName),
		"- 文件2: " + filepath.Join(dir, csvName) + "（原名 步数_记录.csv，",
	} {
		if !strings.Contains(note, want) {
			t.Fatalf("note lacks %q:\n%s", want, note)
		}
	}
	paste := managerPasteText("hi", []string{zipName, imgName})
	if !strings.Contains(paste, "文件1: "+filepath.Join(dir, zipName)) || !strings.Contains(paste, "图片1: "+filepath.Join(dir, imgName)) {
		t.Fatalf("manager paste %q", paste)
	}
	if got := uploadLogName(csvName); strings.Contains(got, "步数") || !strings.HasPrefix(got, "file-") || !strings.HasSuffix(got, ".csv") {
		t.Fatalf("log name keeps the original name: %q", got)
	}
}

func TestUploadDataFileRejects(t *testing.T) {
	t.Setenv("WEZDECK_REMOTE_UPLOADS", t.TempDir())
	cases := []struct {
		name, file string
		data       []byte
	}{
		{"unsupported extension", "run.exe", []byte("MZ")},
		{"zip without its magic", "a.zip", []byte("not a zip")},
		{"fit without its magic", "a.fit", make([]byte, 20)},
		{"binary posing as csv", "a.csv", []byte("a,b\x00c")},
		{"broken json", "a.json", []byte("{")},
	}
	for i, c := range cases {
		id := fmt.Sprintf("0123abcd-0000-4000-8000-00000000020%d", i)
		if _, err := uploadChunk(dataChunkArgs(id, 0, 1, "", c.file, c.data)); err == nil {
			t.Errorf("%s: accepted", c.name)
		}
	}
	fit := append(make([]byte, 8), []byte(".FIT")...)
	utf16 := []byte{0xff, 0xfe, 'a', 0, ',', 0}
	for i, c := range []struct {
		file string
		data []byte
	}{{"a.fit", fit}, {"u.txt", utf16}, {"g.gpx", []byte("<gpx/>")}} {
		id := fmt.Sprintf("0123abcd-0000-4000-8000-00000000030%d", i)
		if _, err := uploadChunk(dataChunkArgs(id, 0, 1, "", c.file, c.data)); err != nil {
			t.Errorf("%s refused: %v", c.file, err)
		}
	}
}

// Images keep their 8 MB cap; a data file may be larger.
func TestUploadDataFileLargerCap(t *testing.T) {
	t.Setenv("WEZDECK_REMOTE_UPLOADS", t.TempDir())
	total := uploadFileMax/uploadChunkMax + 2
	big := make([]byte, uploadChunkMax)
	copy(big, "PK\x03\x04")
	for seq := 0; seq < total; seq++ {
		if _, err := uploadChunk(dataChunkArgs("0123abcd-0000-4000-8000-000000000401", seq, total, "", "big.zip", big)); err != nil {
			t.Fatalf("chunk %d: %v", seq, err)
		}
	}
	var err error
	for seq := 0; seq < total && err == nil; seq++ {
		_, err = uploadChunk(chunkArgs("0123abcd-0000-4000-8000-000000000402", seq, total, "image/png", big))
	}
	if err == nil {
		t.Fatal("an image past 8 MB was accepted")
	}
}
