package main

// How a repository looks in the web list (its row avatar, repo-avatar.tsx):
// the `sessions` reply carries `repo_looks` {label: {icon, text, color}} for
// the repos on screen. `icon` is a hash only — the bytes come once from
// `repo.icon {hash}` and the browser keeps them, so a poll never resends an
// image. Per repo, in order:
//   1. wezterm-x/local/repos.json `{"<repo>": {"icon", "text", "color"}}`
//      (key: the checkout's basename or its display label; icon absolute,
//      `~/`, or relative to the repo root);
//   2. an icon the repo already has: a manifest's maskable icon (full-bleed,
//      made to be cut to a circle), apple-touch-icon / Next's app icons,
//      then favicon.svg / logo files — under the root, the usual web dirs
//      (web/, app/, apps/*, packages/*, …) and any tracked app dir up to four
//      levels down (gitAppDirs: fe1's cloud/apps/team/);
//   3. nothing: the web writes the name in two lines.
// PNG / JPEG are scaled down to 96 px; SVG and others pass through under
// 64 KiB. Looks are cached per repo for 5 minutes (and the config's mtime).

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

type repoLook struct {
	Icon  string `json:"icon,omitempty"`
	Text  string `json:"text,omitempty"`
	Color string `json:"color,omitempty"`
	// IconSource: config (repos.json / an upload), repo (found in it) or
	// text (repos.json "icon": "none": the name, never an icon)
	IconSource string `json:"icon_source,omitempty"`
}

type repoLookConfigEntry struct {
	Icon  string `json:"icon"`
	Text  string `json:"text"`
	Color string `json:"color"`
}

type repoIconBlob struct {
	mime string
	data []byte
}

const (
	// repos.json "icon": "none" — text even when the repo has an icon
	repoIconNone    = "none"
	repoIconPx      = 96
	repoIconMaxRaw  = 64 << 10
	repoIconMaxFile = 2 << 20
	repoLookTTL     = 5 * time.Minute
)

var (
	repoHexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

	repoLookMu    sync.Mutex
	repoLookCache = map[string]repoLookCached{}
	repoIcons     sync.Map // hash → repoIconBlob
)

type repoLookCached struct {
	look     repoLook
	at       time.Time
	cfgMtime time.Time
}

// repoLookConfigPath: overridable for tests.
var repoLookConfigPath = func() string {
	if root := wezrepo.Root(); root != "" {
		return filepath.Join(root, "wezterm-x", "local", "repos.json")
	}
	return ""
}

func readRepoLookConfig() (map[string]repoLookConfigEntry, time.Time) {
	path := repoLookConfigPath()
	if path == "" {
		return nil, time.Time{}
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, time.Time{}
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, info.ModTime()
	}
	var cfg map[string]repoLookConfigEntry
	if err := json.Unmarshal(body, &cfg); err != nil {
		hostlog.Logf("repo_look", "outcome=config_invalid err=%q", err)
		return nil, info.ModTime()
	}
	return cfg, info.ModTime()
}

// repoLooksFor: the look of every repo the cards show, by display label.
func repoLooksFor(cards []sessionCard) map[string]repoLook {
	out := map[string]repoLook{}
	var cfg map[string]repoLookConfigEntry
	var cfgMtime time.Time
	loaded := false
	for _, card := range cards {
		if card.RepoRoot == "" || card.TicketID != "" {
			continue
		}
		label := card.RepoLabel
		if label == "" {
			label = card.Repo
		}
		if _, done := out[label]; done || label == "" {
			continue
		}
		if !loaded {
			cfg, cfgMtime = readRepoLookConfig()
			loaded = true
		}
		look := cachedRepoLook(card.RepoRoot, card.Repo, label, cfg, cfgMtime)
		if look != (repoLook{}) {
			out[label] = look
		}
	}
	return out
}

// repoLookOf: one repo's look (the `repos` reply), nil when it has none.
func repoLookOf(root, label string) *repoLook {
	cfg, mtime := readRepoLookConfig()
	look := cachedRepoLook(root, filepath.Base(root), label, cfg, mtime)
	if look == (repoLook{}) {
		return nil
	}
	return &look
}

func cachedRepoLook(root, name, label string, cfg map[string]repoLookConfigEntry, cfgMtime time.Time) repoLook {
	now := time.Now()
	repoLookMu.Lock()
	hit, ok := repoLookCache[root]
	repoLookMu.Unlock()
	if ok && now.Sub(hit.at) < repoLookTTL && hit.cfgMtime.Equal(cfgMtime) {
		return hit.look
	}
	start := time.Now()
	look, source := resolveRepoLook(root, name, label, cfg)
	repoLookMu.Lock()
	repoLookCache[root] = repoLookCached{look: look, at: now, cfgMtime: cfgMtime}
	repoLookMu.Unlock()
	hostlog.Logf("repo_look", "repo=%q source=%s icon=%t text=%t color=%t ms=%d",
		name, source, look.Icon != "", look.Text != "", look.Color != "", time.Since(start).Milliseconds())
	return look
}

// resolveRepoLook returns the look and where its icon came from (for the log).
func resolveRepoLook(root, name, label string, cfg map[string]repoLookConfigEntry) (repoLook, string) {
	entry, ok := cfg[name]
	if !ok {
		entry = cfg[label]
	}
	look := repoLook{Text: strings.TrimSpace(entry.Text)}
	if repoHexColor.MatchString(entry.Color) {
		look.Color = strings.ToLower(entry.Color)
	}
	source := "none"
	var path string
	if entry.Icon == repoIconNone {
		// the name in two lines even where the repo ships an icon
		look.IconSource = "text"
		return look, "config:text"
	}
	if entry.Icon != "" {
		path = resolveRepoIconPath(root, entry.Icon)
		source = "config"
	} else if found := detectRepoIcon(root); found != "" {
		path = found
		rel, _ := filepath.Rel(root, found)
		source = "repo:" + rel
	}
	if path != "" {
		if hash, err := loadRepoIcon(path); err == nil {
			look.Icon = hash
			look.IconSource = strings.SplitN(source, ":", 2)[0]
		} else {
			source += ",unreadable"
		}
	}
	return look, source
}

func resolveRepoIconPath(root, p string) string {
	p = strings.TrimSpace(p)
	if strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, p[2:])
		}
	}
	if filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(root, p)
}

// repoWebDirs: the root, then the dirs a web app usually lives in.
func repoWebDirs(root string) []string {
	dirs := []string{root}
	for _, d := range []string{"web", "app", "frontend", "client", "site", "www"} {
		dirs = append(dirs, filepath.Join(root, d))
	}
	for _, pattern := range []string{"apps/*", "packages/*"} {
		matches, _ := filepath.Glob(filepath.Join(root, pattern))
		sort.Strings(matches)
		dirs = append(dirs, matches...)
	}
	dirs = append(dirs, gitAppDirs(root)...)
	out := dirs[:0]
	seen := map[string]bool{}
	for _, d := range dirs {
		if seen[d] {
			continue
		}
		seen[d] = true
		if info, err := os.Stat(d); err == nil && info.IsDir() {
			out = append(out, d)
		}
	}
	return out
}

// appIconFiles: where a web app keeps the icons detectRepoIcon reads,
// relative to the app's dir — found anywhere the repo tracks them.
var appIconFiles = []string{
	"public/manifest.webmanifest", "public/manifest.json", "public/site.webmanifest",
	"public/apple-touch-icon.png", "public/favicon.svg",
	"app/icon.png", "app/icon.svg", "app/apple-icon.png",
	"src/app/icon.png", "src/app/icon.svg", "src/app/apple-icon.png",
}

// not an app's own icon: tests, fixtures, examples, vendored code
var notAppDir = regexp.MustCompile(`(^|/)(node_modules|vendor|tests?|__tests__|e2e|fixtures?|examples?|docs?)(/|$)`)

// gitAppDirs: app dirs deeper than repoWebDirs' fixed ones (fe1 keeps its
// app under cloud/apps/team/) — every tracked dir holding an appIconFiles
// path, at most four levels down, shallowest first.
func gitAppDirs(root string) []string {
	args := []string{"-C", root, "ls-files", "-z", "--"}
	for _, f := range appIconFiles {
		args = append(args, "*"+f)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", args...).Output()
	if err != nil {
		return nil
	}
	found := map[string]bool{}
	for _, path := range strings.Split(string(out), "\x00") {
		for _, f := range appIconFiles {
			if !strings.HasSuffix(path, "/"+f) {
				continue
			}
			dir := strings.TrimSuffix(path, "/"+f)
			if strings.Count(dir, "/") < 4 && !notAppDir.MatchString(dir) {
				found[dir] = true
			}
		}
	}
	dirs := make([]string, 0, len(found))
	for d := range found {
		dirs = append(dirs, d)
	}
	sort.Slice(dirs, func(i, j int) bool {
		di, dj := strings.Count(dirs[i], "/"), strings.Count(dirs[j], "/")
		if di != dj {
			return di < dj
		}
		return dirs[i] < dirs[j]
	})
	for i, d := range dirs {
		dirs[i] = filepath.Join(root, d)
	}
	return dirs
}

// detectRepoIcon: the best icon the repo already ships, "" when none.
func detectRepoIcon(root string) string {
	dirs := repoWebDirs(root)
	tiers := []func(dir string) string{
		func(dir string) string { return manifestIcon(dir, true) },
		func(dir string) string {
			return firstFile(dir, "public/apple-touch-icon.png", "static/apple-touch-icon.png",
				"app/apple-icon.png", "src/app/apple-icon.png")
		},
		func(dir string) string {
			return firstFile(dir, "app/icon.png", "app/icon.svg", "src/app/icon.png", "src/app/icon.svg")
		},
		func(dir string) string { return manifestIcon(dir, false) },
		func(dir string) string {
			return firstFile(dir, "public/favicon.svg", "public/icon.svg", "public/logo.svg", "public/logo.png",
				"static/favicon.svg", "static/logo.svg", "static/logo.png", "assets/logo.svg", "assets/logo.png",
				".github/logo.svg", ".github/logo.png", "logo.svg", "logo.png", "public/favicon.png")
		},
	}
	for _, tier := range tiers {
		for _, dir := range dirs {
			if found := tier(dir); found != "" {
				return found
			}
		}
	}
	return ""
}

func firstFile(dir string, names ...string) string {
	for _, name := range names {
		p := filepath.Join(dir, name)
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() {
			return p
		}
	}
	return ""
}

// manifestIcon: a web manifest's largest icon — maskable ones only, or the
// rest when `maskable` is false.
func manifestIcon(dir string, maskable bool) string {
	for _, name := range []string{"public/manifest.webmanifest", "public/manifest.json", "public/site.webmanifest",
		"static/manifest.json", "static/manifest.webmanifest", "manifest.webmanifest"} {
		path := filepath.Join(dir, name)
		body, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var m struct {
			Icons []struct {
				Src     string `json:"src"`
				Sizes   string `json:"sizes"`
				Purpose string `json:"purpose"`
			} `json:"icons"`
		}
		if json.Unmarshal(body, &m) != nil {
			continue
		}
		best, bestSize := "", -1
		for _, icon := range m.Icons {
			isMask := strings.Contains(icon.Purpose, "maskable")
			if isMask != maskable || icon.Src == "" || strings.Contains(icon.Src, "://") {
				continue
			}
			size := 0
			for _, s := range strings.Fields(icon.Sizes) {
				if s == "any" {
					size = 1 << 20
					break
				}
				if w, _, ok := strings.Cut(s, "x"); ok {
					if n, err := strconv.Atoi(w); err == nil && n > size {
						size = n
					}
				}
			}
			// "/x.png" is the site root: the manifest's own dir (public/)
			p := filepath.Join(filepath.Dir(path), strings.TrimPrefix(icon.Src, "/"))
			if info, err := os.Stat(p); err != nil || !info.Mode().IsRegular() {
				continue
			}
			if size > bestSize {
				best, bestSize = p, size
			}
		}
		if best != "" {
			return best
		}
	}
	return ""
}

// loadRepoIcon reads, shrinks and keeps an icon; returns its hash.
func loadRepoIcon(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.Size() > repoIconMaxFile {
		return "", errors.New("icon too large")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	blob, err := shrinkRepoIcon(path, raw)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(append([]byte(blob.mime+"\n"), blob.data...))
	hash := hex.EncodeToString(sum[:8])
	repoIcons.Store(hash, blob)
	return hash, nil
}

func shrinkRepoIcon(path string, raw []byte) (repoIconBlob, error) {
	ext := strings.ToLower(filepath.Ext(path))
	switch ext {
	case ".png", ".jpg", ".jpeg":
		var img image.Image
		var err error
		if ext == ".png" {
			img, err = png.Decode(bytes.NewReader(raw))
		} else {
			img, err = jpeg.Decode(bytes.NewReader(raw))
		}
		if err != nil {
			return repoIconBlob{}, err
		}
		b := img.Bounds()
		if b.Dx() <= repoIconPx && b.Dy() <= repoIconPx && len(raw) <= repoIconMaxRaw {
			mime := "image/png"
			if ext != ".png" {
				mime = "image/jpeg"
			}
			return repoIconBlob{mime: mime, data: raw}, nil
		}
		var out bytes.Buffer
		if err := png.Encode(&out, shrinkImage(img, repoIconPx)); err != nil {
			return repoIconBlob{}, err
		}
		return repoIconBlob{mime: "image/png", data: out.Bytes()}, nil
	case ".svg":
		if len(raw) > repoIconMaxRaw {
			return repoIconBlob{}, errors.New("svg too large")
		}
		return repoIconBlob{mime: "image/svg+xml", data: raw}, nil
	case ".webp":
		if len(raw) > repoIconMaxRaw {
			return repoIconBlob{}, errors.New("webp too large")
		}
		return repoIconBlob{mime: "image/webp", data: raw}, nil
	}
	return repoIconBlob{}, errors.New("unsupported icon type " + ext)
}

// shrinkImage: an area average down to `px` on the long side.
func shrinkImage(src image.Image, px int) image.Image {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= px && h <= px {
		return src
	}
	dw, dh := px, px
	if w > h {
		dh = max(1, h*px/w)
	} else if h > w {
		dw = max(1, w*px/h)
	}
	dst := image.NewNRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < dh; y++ {
		y0, y1 := b.Min.Y+y*h/dh, b.Min.Y+max((y+1)*h/dh, y*h/dh+1)
		for x := 0; x < dw; x++ {
			x0, x1 := b.Min.X+x*w/dw, b.Min.X+max((x+1)*w/dw, x*w/dw+1)
			var r, g, bl, a, n uint64
			for sy := y0; sy < y1; sy++ {
				for sx := x0; sx < x1; sx++ {
					c := color.NRGBAModel.Convert(src.At(sx, sy)).(color.NRGBA)
					// premultiply so transparent pixels do not darken edges
					r += uint64(c.R) * uint64(c.A)
					g += uint64(c.G) * uint64(c.A)
					bl += uint64(c.B) * uint64(c.A)
					a += uint64(c.A)
					n++
				}
			}
			px := color.NRGBA{}
			if a > 0 {
				px = color.NRGBA{R: uint8(r / a), G: uint8(g / a), B: uint8(bl / a), A: uint8(a / n)}
			}
			dst.SetNRGBA(x, y, px)
		}
	}
	return dst
}

// repoIconRPC: `repo.icon {hash}` (read) → {mime, data (base64)}; the hash
// comes from a `sessions` reply's repo_looks.
func repoIconRPC(args json.RawMessage) (any, error) {
	var in struct {
		Hash string `json:"hash"`
	}
	if json.Unmarshal(args, &in) != nil || in.Hash == "" {
		return nil, errors.New("repo.icon: hash required")
	}
	v, ok := repoIcons.Load(in.Hash)
	if !ok {
		return nil, errors.New("repo.icon: unknown icon")
	}
	blob := v.(repoIconBlob)
	return map[string]any{"ok": true, "mime": blob.mime, "data": base64.StdEncoding.EncodeToString(blob.data)}, nil
}
