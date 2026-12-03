#!/usr/bin/env bash
# Reproduce a reported web console problem on this machine, from the
# person's own data: a real transcript, their device's viewport, and (with
# --from) a replay of the moments around the report — the agent's lines land
# at their recorded pace and the person's messages are sent from the page.
# Rung 1 of the repro ladder (docs/daily-workflow.md#verification): after
# `wezdeck-host diag` brought the client data, before a real agent turn or
# the person's own device.
#
#   scripts/dev/repro-session.sh --id SID [--diag SNAPSHOT.json]
#       [--scenario open|scroll-up|fling|replay] [--from ISO] [--to ISO]
#       [--speed N] [--status idle|running] [--swipes N] [--record MS]
#       [--browser ego|playwright] [--out DIR] [--keep]
#
# --id        a Claude session id; its transcript is copied from
#             ~/.claude/projects/*/SID.jsonl (read only)
# --diag      a diagnostics snapshot (remote-uploads/diagnostics-*.json):
#             viewport, devicePixelRatio and touch come from it (else a
#             390×844 phone)
# --scenario  open: land and record; scroll-up: finger swipes up the
#             history (a fine-pointer snapshot: trackpad-like wheel runs);
#             fling: fast flicks that coast on (the browser's own fling, as a
#             real finger leaves it), one every 1.2 s; replay: lines from --from to --to land at their pace
#             (÷ --speed), human messages in that window are sent from the
#             composer 1 s before their line (default: replay with --from,
#             else open)
# --browser   ego (default: the WezDeck browser slot, a visible task space
#             「wezdeck 复现」, Windows GPU and fonts) or playwright (headless
#             Chromium in WSL: no window, but it did not scroll-anchor a mount
#             that phones and ego did — logic and timing only)
#
# Runs its own stack (own state dir, port and a throwaway HOME holding the
# copied transcript), so it never touches the shared test stack, the live
# relay or ~/.claude. Prints findings (analyze.py: jump / dip / gone / fade)
# and the frames around each event; OUT keeps run.log, replay.log,
# summary.json. Exit 0 = nothing found, 1 = findings, 2 = setup. Logs one
# `category=web_repro` row per run.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
lib="$here/repro-session"
sid='' diag='' scenario='' from='-' to='-' speed=1 status=idle swipes=12
record=0 browser=ego out='' keep=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --id) sid=$2; shift 2 ;;
    --diag) diag=$2; shift 2 ;;
    --scenario) scenario=$2; shift 2 ;;
    --from) from=$2; shift 2 ;;
    --to) to=$2; shift 2 ;;
    --speed) speed=$2; shift 2 ;;
    --status) status=$2; shift 2 ;;
    --swipes) swipes=$2; shift 2 ;;
    --record) record=$2; shift 2 ;;
    --browser) browser=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --keep) keep=1; shift ;;
    -h|--help) sed -n '2,36p' "$0"; exit 0 ;;
    *) echo "repro-session: unknown argument $1" >&2; exit 2 ;;
  esac
done
[[ -n "$sid" ]] || { echo "repro-session: --id SID is required" >&2; exit 2; }
[[ -n "$scenario" ]] || { [[ "$from" != - ]] && scenario=replay || scenario=open; }
[[ "$scenario" != replay || "$from" != - ]] || { echo "repro-session: replay needs --from" >&2; exit 2; }
case "$browser" in ego|playwright) ;; *) echo "repro-session: --browser ego|playwright" >&2; exit 2 ;; esac
src="$(ls "$HOME"/.claude/projects/*/"$sid".jsonl 2>/dev/null | head -1)"
[[ -n "$src" ]] || { echo "repro-session: no transcript for $sid under ~/.claude/projects" >&2; exit 2; }
if [[ "$browser" == ego ]]; then
  command -v ego-browser >/dev/null || { echo "repro-session: ego-browser not on PATH" >&2; exit 2; }
fi

state_root="${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/repro-session"
out="${out:-$state_root/$(date +%Y%m%d-%H%M%S)-$scenario}"
mkdir -p "$out"
work="$(mktemp -d /tmp/wd-repro-XXXX)"
stack_dir="$work/stack" home="$work/home" tree="$work/tree" sock="$work/agent.sock"
mkdir -p "$stack_dir" "$home" "$tree" "$work/bin"
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
stack_env=(env WEZDECK_TEST_STACK_DIR="$stack_dir" WEZDECK_TEST_STACK_PORT="$port")
pids=()
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  "${stack_env[@]}" "$repo/scripts/dev/remote-test-stack.sh" stop >/dev/null 2>&1 || true
  tmux -S "$sock" kill-server 2>/dev/null || true
  if [[ "$keep" == 1 ]]; then echo "kept: $work"; else rm -rf "$work"; fi
}
trap cleanup EXIT

# the device: viewport, pixel ratio, touch — from the person's snapshot
read -r w h dpr mobile < <(python3 - "$diag" <<'PY'
import json, sys
w, h, dpr, mobile = 390, 844, 3, True
if sys.argv[1]:
    d = json.load(open(sys.argv[1]))
    w, h = d.get("viewport", {}).get("inner", [w, h])
    dpr = d.get("devicePixelRatio", dpr)
    # pointer is {"coarse": bool, ...}: a fine pointer (mouse, trackpad) is a desktop
    pointer = d.get("pointer") or {}
    mobile = bool(pointer.get("coarse")) if isinstance(pointer, dict) else "coarse" in str(pointer)
    mobile = mobile or "Mobile" in d.get("userAgent", "")
print(w, h, dpr, "true" if mobile else "false")
PY
)

# the conversation: a copy in the throwaway HOME, where the relay looks for
# a pane whose cwd is $tree (as the session-queued-handoff test does)
dst="$home/.claude/projects/$(printf '%s' "$tree" | sed 's/[^A-Za-z0-9]/-/g')/$sid.jsonl"
mkdir -p "$(dirname "$dst")"
python3 "$lib/replay.py" plan "$src" "$dst" "$from" "$to" "$speed" >"$work/plan.json"
read -r lines sends duration < <(jq -r '[(.lines|length), (.sends|length), .duration] | @tsv' "$work/plan.json")
echo "repro-session: $sid  scenario=$scenario  browser=$browser  viewport=${w}x${h}@${dpr} mobile=$mobile  replay lines=$lines sends=$sends ${duration}ms"

echo "repro-session: starting an own test stack on :$port (reuses the web build when current)…"
"${stack_env[@]}" "$repo/scripts/dev/remote-test-stack.sh" start --home "$home" >"$work/stack.log" 2>&1 || {
  echo "repro-session: stack failed to start; see $work/stack.log" >&2; keep=1; exit 2; }
base="http://127.0.0.1:$port"
ln -s "$(command -v cat)" "$work/bin/claude"
pane="$(tmux -S "$sock" new-session -d -P -F '#{pane_id}' -s repro -c "$tree" -x 100 -y 20 "$work/bin/claude")"
python3 - "$stack_dir/attention.json" "$sid" "$sock" "$pane" "$status" <<'PY'
import json, sys, time
path, sid, sock, pane, status = sys.argv[1:]
now = int(time.time() * 1000)
json.dump({"entries": {sid: dict(session_id=sid, status=status, agent_name="claude",
    tmux_socket=sock, tmux_session="repro", tmux_pane=pane, ts=now,
    **({"turn_started": now} if status == "running" else {}))}, "recent": []}, open(path, "w"))
PY

# writes need an approved device: approve whatever this stack's page asks for
if [[ "$sends" -gt 0 ]]; then
  (while :; do
    for d in $(jq -r '.pending[]?.id' "$stack_dir/devices.json" 2>/dev/null); do
      WEZDECK_REMOTE_DEVICES="$stack_dir/devices.json" WEZDECK_APPROVE_WAIT_S=1 \
        "$repo/scripts/dev/install-remote-relay.sh" --approve "$d" >/dev/null 2>&1 || true
    done
    sleep 0.5
  done) &
  pids+=($!)
fi

# one clock for both sides: the page lands and approves first, then at
# EPOCH the replay starts on the host and the page's sends follow it
lead=$(( sends > 0 ? 45000 : 25000 ))
epoch=$(( $(date +%s%3N) + lead ))
[[ "$record" -gt 0 ]] || record=$(( duration + 6000 ))
[[ "$scenario" != scroll-up ]] || record=$(( record > swipes * 450 + 3000 ? record : swipes * 450 + 3000 ))
[[ "$scenario" != fling ]] || record=$(( record > swipes * 1300 + 3000 ? record : swipes * 1300 + 3000 ))
if [[ "$lines" -gt 0 ]]; then
  python3 "$lib/replay.py" run "$src" "$dst" "$work/plan.json" "$epoch" "$out/replay.log" \
    "$stack_dir/attention.json" "$sid" &
  pids+=($!)
fi

profile=''
if [[ "$browser" == ego ]]; then
  profile_repo="${WEZDECK_REPO:-$repo}"
  profile="$("$profile_repo/scripts/runtime/browser-profile.sh" resolve --anon 2>/dev/null | jq -r '.backend_profile // empty' || true)"
fi
cfg="$(jq -n --arg base "$base" --arg id "$sid" --arg scenario "$scenario" \
  --argjson w "$w" --argjson h "$h" --argjson dpr "$dpr" --argjson mobile "$mobile" \
  --argjson epoch "$epoch" --argjson record "$record" --argjson swipes "$swipes" \
  --arg profile "$profile" --arg web "$repo/web" --slurpfile plan "$work/plan.json" \
  '{base:$base, token:"dev-client-token", id:$id, scenario:$scenario, w:$w, h:$h,
    dpr:$dpr, mobile:$mobile, epoch:$epoch, recordMs:$record, swipes:$swipes,
    sends:$plan[0].sends, space:"wezdeck 复现", profile:(if $profile == "" then null else $profile end), web:$web}')"
script="$work/run.mjs"
{ printf 'const CFG = %s\n' "$cfg"; cat "$lib/head-$browser.mjs" "$lib/body.mjs"; } >"$script"
echo "repro-session: recording until +$(( record / 1000 ))s after the page is ready…"
set +e
if [[ "$browser" == ego ]]; then
  timeout $(( (lead + record) / 1000 + 90 )) ego-browser nodejs <"$script" >"$out/run.log" 2>&1
else
  (cd "$work" && timeout $(( (lead + record) / 1000 + 90 )) node "$script" >"$out/run.log" 2>&1)
fi
rc=$?
set -e
grep -q '^R done' "$out/run.log" || { echo "repro-session: the browser run did not finish (exit $rc):" >&2; grep -v '^F ' "$out/run.log" | tail -15 >&2; exit 2; }

set +e
python3 "$lib/analyze.py" "$out"
found=$?
set -e
findings="$(jq '.findings | length' "$out/summary.json")"
# shellcheck source=/dev/null
source "$repo/scripts/runtime/runtime-log-lib.sh"
runtime_log_info web_repro "repro session finished" scenario="$scenario" browser="$browser" \
  findings="$findings" frames="$(jq '.frames' "$out/summary.json")" out="$out" || true
echo "out: $out"
exit "$found"
