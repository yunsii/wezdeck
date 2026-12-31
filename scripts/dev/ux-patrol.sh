#!/usr/bin/env bash
# Web UX patrol (docs/ux-patrol.md): walk any web app like a person on named
# desktop and mobile device profiles, read-only, and report what a person
# would feel — dropped frames, long frames, layout shifts, clipped or
# sideways-scrolling layout, small targets, errors — with evidence.
#
#   wezdeck ux-patrol run --scenario FILE [--url URL] [--device A,B]
#                         [--repeat N] [--out DIR] [--browser windows|headless]
#                         [--auth off]
#   wezdeck ux-patrol serve [--run DIR ...] [--port N]
#   wezdeck ux-patrol annotate DIR
#   wezdeck ux-patrol devices [--json]
#   wezdeck ux-patrol selfcheck
#
# FILE is YAML or JSON (format in docs/ux-patrol.md, Scenario file). --url
# alone runs a default scenario (load, scroll three screens, snapshot).
# --browser windows opens a visible Chrome on the Windows host (real GPU,
# vsync, touch gestures); keep it in front, uncovered, for the whole run —
# a hidden page voids the run. Default: the scenario's `browser`, else
# headless (selfcheck always runs headless).
# A scenario's `auth` block signs the run in from Ego, a command or a file
# (docs/ux-patrol.md, Login state); the state stays in memory. --auth off
# runs the same scenario signed out.
# Exit 0 = clean, 1 = candidates (OUT/summary.json), 2 = setup error.
# Mutating requests, the scenario's block_hosts and never_click controls are
# blocked in the engine. OUT defaults to ~/.local/state/wezdeck/ux-patrol/;
# runs older than 30 days are removed at the start of each run. Logs one
# `category=ux_patrol` row per run.
# serve opens a local review page (127.0.0.1, tokenized URL) over the runs in
# OUT's parent and any --run DIR: candidates boxed on their screenshots
# (marks.json), confirm / reject / add a box; verdicts go to DIR/review.json.
# annotate writes DIR/evidence/<device>/annotated-<shot>.png for sharing.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
eng="$here/ux-patrol"

web_dir() {
  if [[ -d "$repo/web/node_modules/@playwright/test" ]]; then printf '%s\n' "$repo/web"; return; fi
  local common
  common="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [[ -n "$common" && -d "$(dirname "$common")/web/node_modules/@playwright/test" ]]; then
    printf '%s\n' "$(dirname "$common")/web"; return
  fi
  echo "ux-patrol: Playwright not installed; run pnpm install in web/" >&2
  exit 2
}

cmd="${1:-}"
[[ $# -gt 0 ]] && shift
case "$cmd" in
  devices)
    node --input-type=module -e "
      const { DEVICES } = await import('$eng/devices.mjs')
      if (process.argv[1] === '--json') console.log(JSON.stringify(DEVICES, null, 2))
      else for (const [n, d] of Object.entries(DEVICES))
        console.log([n.padEnd(13), d.class.padEnd(8), (d.width + 'x' + d.height + '@' + d.dpr).padEnd(16), (d.cpu_target ? 'cpu ' + d.cpu_target + ' tier' : 'cpu ' + d.cpu + 'x').padEnd(13), (d.net || 'no throttle').padEnd(12), d.engine === 'chromium' ? 'L1' : 'L2 (not implemented)'].join(' '))
    " "${1:-}"
    ;;
  calibrate)
    # measure this host and print the throttling rate per CPU tier
    exec node "$eng/engine.mjs" --calibrate --web "$(web_dir)" "$@"
    ;;
  serve)
    exec node "$eng/serve.mjs" "$@"
    ;;
  annotate)
    [[ -n "${1:-}" && -d "$1" ]] || { echo "ux-patrol annotate: give a run directory" >&2; exit 2; }
    exec node "$eng/marks.mjs" --run "$(cd "$1" && pwd)" --web "$(web_dir)"
    ;;
  selfcheck)
    exec node "$eng/selfcheck.mjs" --web "$(web_dir)" "$@"
    ;;
  run)
    scenario='' url='' devices='' repeat=3 out='' headed=false browser='' auth=''
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --scenario) scenario=$2; shift 2 ;;
        --url) url=$2; shift 2 ;;
        --device) devices=$2; shift 2 ;;
        --repeat) repeat=$2; shift 2 ;;
        --out) out=$2; shift 2 ;;
        --headed) headed=true; shift ;;
        --browser) browser=$2; shift 2 ;;
        --auth) auth=$2; shift 2 ;;
        *) echo "ux-patrol: unknown argument $1" >&2; exit 2 ;;
      esac
    done
    [[ -n "$scenario" || -n "$url" ]] || { echo "ux-patrol run: --scenario or --url is required" >&2; exit 2; }
    [[ -z "$auth" || "$auth" == off ]] || { echo "ux-patrol run: --auth takes only off" >&2; exit 2; }
    state="${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/ux-patrol"
    mkdir -p "$state"
    find "$state" -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} + 2>/dev/null || true
    name="$(basename "${scenario:-url}" | sed 's/\.[a-z]*$//')${auth:+-signed-out}"
    out="${out:-$state/$(date +%Y%m%d-%H%M%S)-$name}"
    mkdir -p "$out"
    ego="$(command -v ego-browser || true)"
    if [[ -z "$ego" && -x "$repo/scripts/runtime/cli/ego-browser" ]]; then ego="$repo/scripts/runtime/cli/ego-browser"; fi
    python3 - "$scenario" "$url" "$devices" "$repeat" "$out" "$headed" "$(web_dir)" "$browser" "$auth" "$ego" > "$out/config.json" <<'PY'
import json, sys, yaml
scenario, url, devices, repeat, out, headed, web, browser, auth, ego = sys.argv[1:]
sc = yaml.safe_load(open(scenario)) if scenario else {
    "name": "url", "steps": [{"wait": {"networkidle": 3000}}, {"scroll": {"times": 3}}, {"snapshot": "end"}]}
if url:
    sc["url"] = url
if not sc.get("url") and not sc.get("url_template"):
    sys.exit("ux-patrol run: the scenario has no url")
print(json.dumps({"scenario": sc, "devices": [d for d in devices.split(",") if d], "repeat": int(repeat),
                  "out": out, "headed": headed == "true", "web": web, "settleMs": 600, "navTimeoutMs": 45000,
                  "browser": browser or sc.get("browser") or "headless",
                  "auth": auth or None, "egoBin": ego or None}))
PY
    start=$(date +%s%3N)
    set +e
    node "$eng/engine.mjs" --config "$out/config.json"
    rc=$?
    set -e
    summary="$out/summary.json"
    # shellcheck source=/dev/null
    source "$repo/scripts/runtime/runtime-log-lib.sh"
    runtime_log_info ux_patrol "run finished" scenario="$name" rc="$rc" \
      candidates="$(jq -r '.candidate_count // 0' "$summary" 2>/dev/null || echo 0)" \
      blocked="$(jq -r '.blocked | length' "$summary" 2>/dev/null || echo 0)" \
      devices="$(jq -r '.devices | keys | join(",")' "$summary" 2>/dev/null || echo '')" \
      duration_ms="$(( $(date +%s%3N) - start ))" out="$out" || true
    echo "out: $out"
    exit "$rc"
    ;;
  -h|--help|help|'')
    sed -n '2,32p' "$0"
    ;;
  *)
    echo "ux-patrol: unknown command $cmd (run | serve | annotate | devices | calibrate | selfcheck)" >&2
    exit 2
    ;;
esac
