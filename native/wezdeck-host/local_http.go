package main

// `wezdeck-host local`: the loopback HTTP entry for a browser on the host
// (internal/localhttp). Runs as wezdeck-local.service
// (scripts/dev/install-local-api.sh) and calls dispatch in-process, the same
// function the Windows Runtime reaches through `wsl.exe … attach`.

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/localhttp"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"
)

const defaultLocalListen = "127.0.0.1:35793"

// the Windows Runtime's defaults (ensure-wezdeck-runtime.ps1 HttpAllowedOrigins)
const defaultLocalOrigins = "https://wezdeck.yuns.love,http://localhost:35790,http://127.0.0.1:35790"

func runLocal(args []string) error {
	fs := flag.NewFlagSet("local", flag.ContinueOnError)
	listen := fs.String("listen", envOr("WEZDECK_LOCAL_LISTEN", defaultLocalListen), "loopback address")
	origins := fs.String("origins", envOr("WEZDECK_LOCAL_ORIGINS", defaultLocalOrigins), "comma-separated allowed origins")
	if err := fs.Parse(args); err != nil {
		return err
	}
	logs := wslRuntimeLogDir()
	logger := localhttp.NewLogger(filepath.Join(logs, "runtime.log"))
	server, err := localhttp.New(localhttp.Config{
		Listen:         *listen,
		AllowedOrigins: splitList(*origins),
		Dispatch:       localDispatch,
		Version:        buildVersion,
		WebEventsLog:   filepath.Join(logs, "web-client.log"),
		DiagnosticLogs: localDiagnosticLogs,
		Desktop:        localDesktop(),
		Logger:         logger,
	})
	if err != nil {
		return err
	}
	// bridge_rpc rows (via=http) go to relay.log next to the Runtime bridge's
	defer hostlog.Init()()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go watchLocalDiag(ctx, server.Nudge, logger)
	go sessionWatch.run(ctx, func(string) { server.Nudge("session") })
	return server.ListenAndServe(ctx)
}

// localDispatch: one bridge action, in-process. The context only bounds the
// wait — dispatch has no cancellation, so a timed-out action finishes on its own.
func localDispatch(ctx context.Context, domain, action string, payload json.RawMessage, origin, agent string) (any, error) {
	done := make(chan response, 1)
	go func() {
		done <- dispatch(request{
			Version:      2,
			Domain:       domain,
			Action:       action,
			Payload:      payload,
			ClientOrigin: origin,
			ClientAgent:  agent,
			Via:          "http",
		})
	}()
	select {
	case res := <-done:
		if !res.OK {
			if res.Error == "" {
				res.Error = "bridge error"
			}
			return nil, errors.New(res.Error)
		}
		return res.Result, nil
	case <-ctx.Done():
		return nil, errors.New("wezdeck-host local: " + ctx.Err().Error())
	}
}

// localDesktop: the platform adapter for OS-only reads. Under WSL that is the
// Windows Runtime (WEZDECK_WINDOWS_RUNTIME_URL overrides its address); other
// hosts have none yet.
func localDesktop() localhttp.Desktop {
	if os.Getenv("WSL_DISTRO_NAME") == "" {
		return nil
	}
	return localhttp.WindowsRuntime{
		BaseURL: envOr("WEZDECK_WINDOWS_RUNTIME_URL", "http://127.0.0.1:35791"),
		// each call carries its own deadline (reads 3 s, actions 15 s)
		Client: &http.Client{},
	}
}

func wslRuntimeLogDir() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "wezterm-runtime", "logs")
}

// windowsRuntimeLogDir: %LOCALAPPDATA%\wezterm-runtime\logs through /mnt/c
// (WEZDECK_WINDOWS_RUNTIME_LOGS overrides; empty when there is none).
func windowsRuntimeLogDir() string {
	if dir := os.Getenv("WEZDECK_WINDOWS_RUNTIME_LOGS"); dir != "" {
		return dir
	}
	matches, _ := filepath.Glob("/mnt/c/Users/*/AppData/Local/wezterm-runtime/logs")
	if len(matches) == 0 {
		return ""
	}
	return matches[0]
}

func localDiagnosticLogs() []localhttp.LogFile {
	wsl := wslRuntimeLogDir()
	files := []localhttp.LogFile{
		{Name: "wsl:runtime.log", Path: filepath.Join(wsl, "runtime.log")},
		{Name: "wsl:web-client.log", Path: filepath.Join(wsl, "web-client.log")},
	}
	if win := windowsRuntimeLogDir(); win != "" {
		for _, name := range []string{"helper.log", "wezterm.log", "manager-bootstrap.log", "web-client.log"} {
			files = append(files, localhttp.LogFile{Name: "windows:" + name, Path: filepath.Join(win, name)})
		}
	}
	return files
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func splitList(s string) []string {
	var out []string
	for _, item := range strings.Split(s, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}
