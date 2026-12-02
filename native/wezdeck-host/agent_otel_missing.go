package main

// Missing-OTel upgrade reason: an agent started while the loopback collector
// was down (agent-otel-lib.sh skips injection, fail-open) keeps reporting only
// the coarser transcript token rate for its whole life. When the collector is
// up now and the agent's environment lacks the launcher's OTel marker, the
// card carries upgrade{reason:"otel"} and the idle upgrade restart resumes it
// through agent-launcher.sh, which injects OTel this time.
//
// Each session gets one such restart per relay process: if the relaunched
// agent still lacks OTel (launcher skipped again, e.g. WEZDECK_OTEL_ENABLED=0
// in the managed env), the session is not restarted again.

import (
	"bytes"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const otelHeartbeatFresh = 90 * time.Second // collector rewrites status every 30 s

var otelRestarted = struct {
	sync.Mutex
	ids map[string]bool
}{ids: map[string]bool{}}

func markOTelRestart(id string) {
	otelRestarted.Lock()
	otelRestarted.ids[id] = true
	otelRestarted.Unlock()
}

func otelRestartedBefore(id string) bool {
	otelRestarted.Lock()
	defer otelRestarted.Unlock()
	return otelRestarted.ids[id]
}

// otelFamily: agent families agent-otel-lib.sh can wire (agy has no route).
func otelFamily(family string) bool {
	return family == "claude" || family == "codex" || family == "grok"
}

// tcpListening reports whether /proc/net/tcp has 127.0.0.1:port in LISTEN.
func tcpListening(procNetTCP []byte, listen string) bool {
	_, portStr, err := net.SplitHostPort(listen)
	if err != nil {
		return false
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return false
	}
	target := fmt.Sprintf("0100007F:%04X", port)
	for _, line := range bytes.Split(procNetTCP, []byte("\n"))[1:] {
		f := strings.Fields(string(line))
		if len(f) > 3 && f[1] == target && f[3] == "0A" {
			return true
		}
	}
	return false
}

// otelCollectorUp: status.json heartbeat is fresh and its port is listening.
func otelCollectorUp(now time.Time) bool {
	snap := cachedOTelStatus()
	if snap == nil || snap.Listen == "" || now.Sub(time.UnixMilli(snap.HeartbeatAtMS)) > otelHeartbeatFresh {
		return false
	}
	raw, err := os.ReadFile("/proc/net/tcp")
	return err == nil && tcpListening(raw, snap.Listen)
}

// envHasOTel: the launcher's injection marker (every wired family appends
// wezdeck.provider=… to OTEL_RESOURCE_ATTRIBUTES), or an explicit opt-out /
// caller-owned endpoint the launcher respects — none of which a restart fixes.
func envHasOTel(environ []byte) bool {
	for _, kv := range bytes.Split(environ, []byte{0}) {
		s := string(kv)
		switch {
		case strings.HasPrefix(s, "OTEL_RESOURCE_ATTRIBUTES=") && strings.Contains(s, "wezdeck.provider="):
			return true
		case s == "WEZDECK_OTEL_ENABLED=0":
			return true
		case strings.HasPrefix(s, "OTEL_EXPORTER_OTLP_ENDPOINT=") || strings.HasPrefix(s, "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT="):
			return true
		}
	}
	return false
}

// otelVerdict decides from what was read; split out for tests.
func otelVerdict(family string, collectorUp bool, environ []byte, environErr error) *agentUpgrade {
	if !otelFamily(family) || !collectorUp || environErr != nil || envHasOTel(environ) {
		return nil
	}
	return &agentUpgrade{Reason: "otel"}
}

// paneOTelMissing: upgrade{reason:"otel"} for a live agent without OTel, or nil.
func paneOTelMissing(sessionID, family string, p agentProcess) *agentUpgrade {
	if os.Getenv("WEZDECK_AGENT_OTEL_RESTART") == "0" || otelRestartedBefore(sessionID) {
		return nil
	}
	environ, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", p.PID))
	return otelVerdict(family, otelCollectorUp(time.Now()), environ, err)
}
