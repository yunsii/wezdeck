package main

// Phone attachments (docs/remote-attachments.md): a screenshot, the
// client's diagnostics snapshot, or a data file (zip export, csv, gpx …)
// travels as signed `upload` chunks (a relay frame stays small enough for a
// DataChannel message), lands as one file under the uploads dir, and a later
// `send` names it so the agent gets the path appended to the message and can
// read it. The host never unpacks a zip: the agent does, so a zip password
// never passes through wezdeck. Files older than 30 days are pruned on every
// completed upload.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const (
	uploadChunkMax = 64 << 10 // decoded bytes per chunk
	uploadFileMax  = 8 << 20
	// data exports run to tens of MB; images stay small (shrunk on the phone)
	uploadDataFileMax   = 64 << 20
	uploadChunksMax     = uploadFileMax / (32 << 10)
	uploadDataChunksMax = uploadDataFileMax / (32 << 10)
	// every unfinished upload sits in memory until its last chunk
	uploadPendingMax = 160 << 20
	uploadKeep       = 30 * 24 * time.Hour
	uploadStaleAge   = 10 * time.Minute
	attachmentsMax   = 6
	uploadStemMax    = 60 // runes of the original name kept in the stored one
)

var (
	uploadIDPattern = regexp.MustCompile(`^[0-9a-f-]{8,64}$`)
	uploadExt       = map[string]string{
		"image/jpeg":       "jpg",
		"image/png":        "png",
		"image/webp":       "webp",
		"image/gif":        "gif",
		"application/json": "json",
	}
	// Data files are keyed by the extension of the picked file's name: phones
	// label csv as text/csv, text/comma-separated-values or
	// application/vnd.ms-excel and gpx/fit as nothing at all, so the MIME
	// is only advisory here.
	uploadDataExt = map[string]bool{
		"zip": true, "csv": true, "tsv": true, "txt": true, "json": true,
		"xml": true, "gpx": true, "fit": true, "tcx": true,
	}
	// file-<yyyymmdd>-<hhmmss>-<id8>[-<original stem>].<ext>
	dataFileNamePattern = regexp.MustCompile(`^file-\d{8}-\d{6}-[0-9a-f-]{8}(?:-(.+))?\.([a-z0-9]+)$`)
)

type pendingUpload struct {
	mime   string
	file   string // original file name of a data file; "" for an image
	total  int
	chunks [][]byte
	got    int
	size   int
	seen   time.Time
}

var (
	uploadsMu sync.Mutex
	uploads   = map[string]*pendingUpload{}
)

func uploadDir() string {
	if p := os.Getenv("WEZDECK_REMOTE_UPLOADS"); p != "" {
		return p
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local/state/wezdeck/remote-uploads")
}

// uploadChunk stores one chunk; the last one writes the file and returns its name.
func uploadChunk(args json.RawMessage) (any, error) {
	var a struct {
		Upload string `json:"upload"`
		Seq    int    `json:"seq"`
		Total  int    `json:"total"`
		Mime   string `json:"mime"`
		// set for a data file: the picked file's name, which decides its type
		Filename string `json:"filename"`
		Data     string `json:"data"`
	}
	if json.Unmarshal(args, &a) != nil || !uploadIDPattern.MatchString(a.Upload) {
		return nil, errors.New("bad upload id")
	}
	var ext string
	limit, chunksMax := uploadFileMax, uploadChunksMax
	if a.Filename != "" {
		ext = dataFileExt(a.Filename)
		if ext == "" {
			return nil, errors.New("unsupported file type (zip, csv, tsv, txt, json, xml, gpx, fit, tcx)")
		}
		limit, chunksMax = uploadDataFileMax, uploadDataChunksMax
	} else {
		var ok bool
		if ext, ok = uploadExt[a.Mime]; !ok {
			return nil, fmt.Errorf("unsupported file type %q", a.Mime)
		}
	}
	if a.Total < 1 || a.Total > chunksMax || a.Seq < 0 || a.Seq >= a.Total {
		return nil, errors.New("bad chunk index")
	}
	data, err := base64.StdEncoding.DecodeString(a.Data)
	if err != nil || len(data) == 0 || len(data) > uploadChunkMax {
		return nil, errors.New("bad chunk data")
	}

	uploadsMu.Lock()
	for id, p := range uploads {
		if time.Since(p.seen) > uploadStaleAge {
			delete(uploads, id)
		}
	}
	p := uploads[a.Upload]
	if p == nil {
		p = &pendingUpload{mime: a.Mime, file: a.Filename, total: a.Total, chunks: make([][]byte, a.Total)}
		uploads[a.Upload] = p
	}
	if p.mime != a.Mime || p.file != a.Filename || p.total != a.Total {
		uploadsMu.Unlock()
		return nil, errors.New("chunk does not match its upload")
	}
	if p.chunks[a.Seq] == nil {
		p.got++
	}
	// a resent chunk replaces the old one: count the difference, or 1-byte
	// chunks resent at 64 KB would slip past uploadFileMax
	p.size += len(data) - len(p.chunks[a.Seq])
	p.chunks[a.Seq] = data
	p.seen = time.Now()
	if p.size > limit {
		delete(uploads, a.Upload)
		uploadsMu.Unlock()
		return nil, fmt.Errorf("file is over %d MB", limit>>20)
	}
	pending := 0
	for _, q := range uploads {
		pending += q.size
	}
	if pending > uploadPendingMax {
		delete(uploads, a.Upload)
		uploadsMu.Unlock()
		return nil, errors.New("the host is busy with other uploads; try again shortly")
	}
	if p.got < p.total {
		got := p.got
		uploadsMu.Unlock()
		return map[string]any{"received": got, "total": a.Total}, nil
	}
	delete(uploads, a.Upload)
	uploadsMu.Unlock()

	body := bytes.Join(p.chunks, nil)
	if a.Filename != "" {
		if !dataContentMatches(ext, body) {
			return nil, errors.New("file content does not match its type")
		}
	} else if !contentMatches(a.Mime, body) {
		return nil, errors.New("file content does not match its type")
	}
	dir := uploadDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	pruneUploads(dir)
	if a.Filename != "" {
		// the bytes as picked (no pretty-printing): an export stays the export
		name := fmt.Sprintf("file-%s-%s", time.Now().Format("20060102-150405"), a.Upload[:8])
		if stem := fileStem(a.Filename); stem != "" {
			name += "-" + stem
		}
		name += "." + ext
		if err := os.WriteFile(filepath.Join(dir, name), body, 0o600); err != nil {
			return nil, err
		}
		return map[string]any{"name": name, "bytes": len(body)}, nil
	}
	prefix := "img"
	if ext == "json" {
		prefix = "diagnostics"
		var pretty bytes.Buffer
		if json.Indent(&pretty, body, "", "  ") == nil {
			body = pretty.Bytes()
		}
	}
	name := fmt.Sprintf("%s-%s-%s.%s", prefix, time.Now().Format("20060102-150405"), a.Upload[:8], ext)
	if err := os.WriteFile(filepath.Join(dir, name), body, 0o600); err != nil {
		return nil, err
	}
	return map[string]any{"name": name, "bytes": len(body)}, nil
}

// contentMatches checks magic bytes so a renamed file cannot pose as an image.
func contentMatches(mime string, b []byte) bool {
	switch mime {
	case "image/jpeg":
		return bytes.HasPrefix(b, []byte{0xff, 0xd8, 0xff})
	case "image/png":
		return bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n"))
	case "image/gif":
		return bytes.HasPrefix(b, []byte("GIF8"))
	case "image/webp":
		return len(b) > 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP"
	case "application/json":
		return json.Valid(b)
	}
	return false
}

// dataFileExt is the lower-case extension of a picked data file's name, or
// "" when that type is not accepted.
func dataFileExt(filename string) string {
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(filename), "."))
	if !uploadDataExt[ext] {
		return ""
	}
	return ext
}

// fileStem keeps the original name (without its extension) readable in the
// stored name, so the agent sees which export it got: letters, digits, '.',
// '_' and '-' (other runes become '_'); never a path, never hidden.
func fileStem(filename string) string {
	base := filename
	if i := strings.LastIndexAny(base, `/\`); i >= 0 {
		base = base[i+1:]
	}
	base = strings.TrimSuffix(base, filepath.Ext(base))
	var b strings.Builder
	n := 0
	for _, r := range base {
		if n >= uploadStemMax {
			break
		}
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r), r == '.', r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteRune('_')
		}
		n++
	}
	return strings.Trim(b.String(), "._-")
}

// dataContentMatches checks what a data file can be checked for: magic
// bytes for zip (encrypted entries keep the same header) and FIT; text
// types must carry no NUL byte unless they open with a UTF-16 BOM (Excel's
// "Unicode text"). GBK or other 8-bit encodings pass: the agent decodes.
func dataContentMatches(ext string, b []byte) bool {
	switch ext {
	case "zip":
		return bytes.HasPrefix(b, []byte("PK\x03\x04")) || bytes.HasPrefix(b, []byte("PK\x05\x06")) || bytes.HasPrefix(b, []byte("PK\x07\x08"))
	case "fit":
		return len(b) >= 12 && string(b[8:12]) == ".FIT"
	case "json":
		return json.Valid(b)
	}
	if bytes.HasPrefix(b, []byte{0xff, 0xfe}) || bytes.HasPrefix(b, []byte{0xfe, 0xff}) {
		return true
	}
	return bytes.IndexByte(b, 0) < 0
}

// isDataFile reports whether a stored upload name is a data file.
func isDataFile(name string) bool { return dataFileNamePattern.MatchString(name) }

// uploadLogName is the stored name without the original file's stem: logs
// keep which upload it was, not what the user's export was called.
func uploadLogName(name string) string {
	m := dataFileNamePattern.FindStringSubmatchIndex(name)
	if m == nil || m[2] < 0 {
		return name
	}
	return name[:m[2]-1] + name[m[3]:]
}

// dataFileLine is one note line for a data file: the path, then the
// original name and the size so the agent knows what it got.
func dataFileLine(n int, path, base string) string {
	detail := ""
	if st, err := os.Stat(path); err == nil {
		detail = humanBytes(st.Size())
	}
	if m := dataFileNamePattern.FindStringSubmatch(base); m != nil && m[1] != "" {
		detail = fmt.Sprintf("原名 %s.%s，%s", m[1], m[2], detail)
	}
	return fmt.Sprintf("文件%d: %s（%s）", n, path, detail)
}

func humanBytes(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d B", n)
}

func pruneUploads(dir string) {
	entries, _ := os.ReadDir(dir)
	pinned := outboxPinnedUploads()
	pruned, kept := 0, 0
	for _, e := range entries {
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > uploadKeep {
			if pinned[e.Name()] {
				kept++
				continue
			}
			if os.Remove(filepath.Join(dir, e.Name())) == nil {
				pruned++
			}
		}
	}
	if pruned > 0 || kept > 0 {
		hostlog.Logf("upload_prune", "pruned=%d pinned_kept=%d", pruned, kept)
	}
}

// attachmentNote resolves uploaded file names (never paths from the phone) and
// renders the lines appended to the message so the agent can open them.
func attachmentNote(names []string) (string, error) {
	if len(names) == 0 {
		return "", nil
	}
	if len(names) > attachmentsMax {
		return "", fmt.Errorf("at most %d attachments", attachmentsMax)
	}
	// images and data files are numbered separately in the order sent: the page puts [图片N] where
	// the user wrote about it, so the text can say which picture it means
	// "网页附件": what the web console sent, from a phone or a desk browser
	// alike (was "[手机附件]"; the page still reads that in old transcripts)
	lines := []string{"[网页附件]"}
	image, file := 0, 0
	for _, n := range names {
		base := filepath.Base(n)
		path := filepath.Join(uploadDir(), base)
		if base != n || base == "." || !strings.Contains(base, "-") {
			return "", fmt.Errorf("bad attachment %q", n)
		}
		if _, err := os.Stat(path); err != nil {
			return "", fmt.Errorf("attachment %q is not on the host (upload it again)", n)
		}
		if isDataFile(base) {
			file++
			lines = append(lines, "- "+dataFileLine(file, path, base))
			continue
		}
		label := "客户端诊断"
		if !strings.HasPrefix(base, "diagnostics-") {
			image++
			label = fmt.Sprintf("图片%d", image)
		}
		lines = append(lines, fmt.Sprintf("- %s: %s", label, path))
	}
	return strings.Join(lines, "\n"), nil
}
