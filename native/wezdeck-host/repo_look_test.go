package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func writeTestPNG(t *testing.T, path string, px int) {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, px, px))
	for y := 0; y < px; y++ {
		for x := 0; x < px; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 16, G: 24, B: 32, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func writeTestFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// A repo's own icon: the manifest's maskable one before apple-touch-icon
// and the rest, found under web/ too (this repo keeps its app in web/).
func TestDetectRepoIcon(t *testing.T) {
	root := t.TempDir()
	if got := detectRepoIcon(root); got != "" {
		t.Fatalf("empty repo: %q", got)
	}
	writeTestFile(t, filepath.Join(root, "logo.svg"), "<svg/>")
	if got := detectRepoIcon(root); got != filepath.Join(root, "logo.svg") {
		t.Fatalf("logo only: %q", got)
	}
	writeTestPNG(t, filepath.Join(root, "web/public/apple-touch-icon.png"), 180)
	if got := detectRepoIcon(root); got != filepath.Join(root, "web/public/apple-touch-icon.png") {
		t.Fatalf("apple-touch over a logo: %q", got)
	}
	writeTestPNG(t, filepath.Join(root, "web/public/icons/icon-maskable-512.png"), 512)
	writeTestPNG(t, filepath.Join(root, "web/public/icons/icon-512.png"), 512)
	writeTestFile(t, filepath.Join(root, "web/public/manifest.webmanifest"), `{"icons":[
	  {"src":"/icons/icon-512.png","sizes":"512x512"},
	  {"src":"/icons/icon-maskable-512.png","sizes":"512x512","purpose":"maskable"},
	  {"src":"https://cdn.example/x.png","sizes":"1024x1024","purpose":"maskable"}]}`)
	if got := detectRepoIcon(root); got != filepath.Join(root, "web/public/icons/icon-maskable-512.png") {
		t.Fatalf("maskable first: %q", got)
	}
}

// repos.json wins over the repo's icon; text and a valid colour pass,
// a bad colour does not; PNGs shrink to 96 px; repo.icon serves the bytes.
func TestRepoLooksFor(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "demo-repo")
	writeTestPNG(t, filepath.Join(repo, "public/apple-touch-icon.png"), 180)
	writeTestPNG(t, filepath.Join(root, "custom.png"), 40)
	cfg := filepath.Join(root, "repos.json")
	old := repoLookConfigPath
	repoLookConfigPath = func() string { return cfg }
	t.Cleanup(func() { repoLookConfigPath = old })
	clear := func() {
		repoLookMu.Lock()
		repoLookCache = map[string]repoLookCached{}
		repoLookMu.Unlock()
	}
	cards := []sessionCard{{Repo: "demo-repo", RepoRoot: repo, RepoLabel: "Demo"}}

	clear()
	looks := repoLooksFor(cards)
	look, ok := looks["Demo"]
	if !ok || look.Icon == "" || look.Text != "" {
		t.Fatalf("auto icon by label: %+v", looks)
	}
	reply, err := repoIconRPC(json.RawMessage(`{"hash":"` + look.Icon + `"}`))
	if err != nil {
		t.Fatal(err)
	}
	data, _ := base64.StdEncoding.DecodeString(reply.(map[string]any)["data"].(string))
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil || img.Bounds().Dx() != repoIconPx {
		t.Fatalf("shrunk to %d px: %v %v", repoIconPx, img.Bounds(), err)
	}

	writeTestFile(t, cfg, `{"demo-repo":{"icon":"../custom.png","text":"演示仓库","color":"#AA3300"},
	  "other":{"color":"red"}}`)
	clear()
	got := repoLooksFor(cards)["Demo"]
	if got.Text != "演示仓库" || got.Color != "#aa3300" || got.Icon == "" || got.Icon == look.Icon {
		t.Fatalf("config wins: %+v (auto icon %s)", got, look.Icon)
	}
	if _, err := repoIconRPC(json.RawMessage(`{"hash":"nope"}`)); err == nil {
		t.Fatal("unknown hash must fail")
	}
	// a ticket card or a card without a repo root adds nothing
	if n := len(repoLooksFor([]sessionCard{{Repo: "x"}, {Repo: "y", RepoRoot: repo, TicketID: "t"}})); n != 0 {
		t.Fatalf("no repo looks expected, got %d", n)
	}
}
