package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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
	writeTestFile(t, cfg, `{"demo-repo":{"icon":"none"}}`)
	clear()
	if got := repoLooksFor(cards)["Demo"]; got.Icon != "" || got.IconSource != "text" {
		t.Fatalf("none beats the repo's icon: %+v", got)
	}
	if _, err := repoIconRPC(json.RawMessage(`{"hash":"nope"}`)); err == nil {
		t.Fatal("unknown hash must fail")
	}
	// a ticket card or a card without a repo root adds nothing
	if n := len(repoLooksFor([]sessionCard{{Repo: "x"}, {Repo: "y", RepoRoot: repo, TicketID: "t"}})); n != 0 {
		t.Fatalf("no repo looks expected, got %d", n)
	}
}

// 我的 › 仓库 › 头像 saves into repos.json: text and colour, an upload kept
// under the icon dir (and served), back to auto, an empty entry removed;
// the repos reply carries the look; bad input is refused.
func TestSetRepoLook(t *testing.T) {
	wd, _ := os.Getwd()
	t.Setenv("WEZDECK_REPO", filepath.Clean(filepath.Join(wd, "../..")))
	t.Setenv("MANAGED_AGENT_PROFILE", "claude")
	repo, _ := newSessionFixture(t)
	dir := t.TempDir()
	cfg := filepath.Join(dir, "repos.json")
	oldCfg, oldIcons := repoLookConfigPath, repoIconUploadDir
	repoLookConfigPath = func() string { return cfg }
	repoIconUploadDir = func() string { return filepath.Join(dir, "icons") }
	t.Cleanup(func() { repoLookConfigPath, repoIconUploadDir = oldCfg, oldIcons })
	name := filepath.Base(repo)
	set := func(v map[string]string) error {
		args, _ := json.Marshal(map[string]string{"repo": repo, "text": v["text"], "color": v["color"],
			"icon": v["icon"], "icon_mime": v["mime"], "icon_data": v["data"]})
		_, err := setRepoLook(args)
		return err
	}
	read := func() map[string]repoLookConfigEntry {
		out := map[string]repoLookConfigEntry{}
		if body, err := os.ReadFile(cfg); err == nil {
			_ = json.Unmarshal(body, &out)
		}
		return out
	}

	if err := set(map[string]string{"text": "演示", "color": "#0369A1"}); err != nil {
		t.Fatal(err)
	}
	if got := read()[name]; got.Text != "演示" || got.Color != "#0369a1" || got.Icon != "" {
		t.Fatalf("text and colour: %+v", got)
	}
	var png bytes.Buffer
	pngPath := filepath.Join(dir, "up.png")
	writeTestPNG(t, pngPath, 200)
	raw, _ := os.ReadFile(pngPath)
	png.Write(raw)
	if err := set(map[string]string{"text": "演示", "icon": "upload", "mime": "image/png",
		"data": base64.StdEncoding.EncodeToString(png.Bytes())}); err != nil {
		t.Fatal(err)
	}
	got := read()[name]
	if !strings.HasPrefix(got.Icon, filepath.Join(dir, "icons", name+"-")) || got.Color != "" {
		t.Fatalf("upload kept, colour cleared: %+v", got)
	}
	listed, _ := listRepos()
	choices := listed.(map[string]any)["repos"].([]repoChoice)
	if len(choices) != 1 || choices[0].Look == nil || choices[0].Look.Icon == "" ||
		choices[0].Look.IconSource != "config" || choices[0].Look.Text != "演示" {
		t.Fatalf("repos reply look: %+v", choices[0].Look)
	}
	if _, err := repoIconRPC(json.RawMessage(`{"hash":"` + choices[0].Look.Icon + `"}`)); err != nil {
		t.Fatal(err)
	}
	if err := set(map[string]string{"icon": "keep", "text": "演示"}); err != nil || read()[name].Icon != got.Icon {
		t.Fatalf("keep: %v %+v", err, read()[name])
	}
	if err := set(map[string]string{"icon": "text"}); err != nil || read()[name].Icon != "none" {
		t.Fatalf("text: %v %+v", err, read()[name])
	}
	listed, _ = listRepos()
	if l := listed.(map[string]any)["repos"].([]repoChoice)[0].Look; l == nil || l.Icon != "" || l.IconSource != "text" {
		t.Fatalf("text look: %+v", l)
	}
	if err := set(map[string]string{"icon": "auto"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := read()[name]; ok {
		t.Fatalf("an empty entry is removed: %+v", read())
	}
	for _, bad := range []map[string]string{
		{"color": "red"},
		{"text": "一二三四五六七八九"},
		{"icon": "upload", "mime": "image/gif", "data": "R0lG"},
		{"icon": "upload", "mime": "image/png", "data": base64.StdEncoding.EncodeToString([]byte("not a png"))},
		{"icon": "nope"},
	} {
		if err := set(bad); err == nil {
			t.Fatalf("refused: %v", bad)
		}
	}
	args, _ := json.Marshal(map[string]string{"repo": "/not/known"})
	if _, err := setRepoLook(args); err == nil {
		t.Fatal("unknown repo must fail")
	}
}

// An app deeper than the fixed dirs (fe1: cloud/apps/team/) is found through
// git's tracked files; a test fixture's manifest is not the repo's icon.
func TestDetectRepoIconInTrackedAppDir(t *testing.T) {
	root := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", root).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	manifest := `{"icons":[{"src":"/icon-maskable-512.png","sizes":"512x512","purpose":"maskable"}]}`
	writeTestPNG(t, filepath.Join(root, "tests/fixtures/web/public/icon-maskable-512.png"), 64)
	writeTestFile(t, filepath.Join(root, "tests/fixtures/web/public/manifest.webmanifest"), manifest)
	if got := detectRepoIcon(root); got != "" {
		t.Fatalf("untracked: %q", got)
	}
	writeTestPNG(t, filepath.Join(root, "cloud/apps/team/public/icon-maskable-512.png"), 64)
	writeTestFile(t, filepath.Join(root, "cloud/apps/team/public/manifest.webmanifest"), manifest)
	writeTestFile(t, filepath.Join(root, "cloud/apps/admin/public/favicon.svg"), "<svg/>")
	if out, err := exec.Command("git", "-C", root, "add", "-A").CombinedOutput(); err != nil {
		t.Fatalf("git add: %v %s", err, out)
	}
	want := filepath.Join(root, "cloud/apps/team/public/icon-maskable-512.png")
	if got := detectRepoIcon(root); got != want {
		t.Fatalf("maskable in a deep app dir: %q, want %q", got, want)
	}
}
