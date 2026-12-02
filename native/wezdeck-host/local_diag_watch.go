package main

// The local entry's half of the diagnostics nudge: it long-polls the relay
// for new requests (GET /diag/wait, relay_diag.go) and tells its open pages
// over /events, so a local page answers `wezdeck-host diag` at once instead
// of on its next fallback poll (host-diag.ts, every 10 s).

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"time"
)

const localDiagRetry = 5 * time.Second

func watchLocalDiag(ctx context.Context, nudge func(kind string), logger *slog.Logger) {
	var gen uint64
	synced, down := false, false
	for ctx.Err() == nil {
		path := "/diag/wait"
		if synced {
			path += "?after=" + strconv.FormatUint(gen, 10)
		}
		out, err := relayControlCall("GET", path, nil, localWaitMax+10*time.Second)
		next, ok := float64(0), false
		if m, isMap := out.(map[string]any); err == nil && isMap {
			next, ok = m["gen"].(float64)
		}
		if !ok {
			// relay down or restarting: the pages' own polls still cover it
			if !down {
				logger.Warn("diag watch lost", "category", "local_http", "error", fmt.Sprint(err))
			}
			synced, down = false, true
			select {
			case <-ctx.Done():
			case <-time.After(localDiagRetry):
			}
			continue
		}
		if down {
			logger.Info("diag watch restored", "category", "local_http")
			down = false
		}
		if synced && uint64(next) != gen {
			nudge("diag")
			logger.Info("diag nudge", "category", "local_http", "gen", uint64(next))
		}
		gen, synced = uint64(next), true
	}
}
