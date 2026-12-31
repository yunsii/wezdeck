#!/usr/bin/env bash
# Where does the main thread go while a long reply streams into a session
# page? Runs its own test stack with a stand-in Claude session, opens the
# session page on a phone viewport with the CPU slowed down, appends one
# reply to the transcript once the page has settled, and prints per run:
# main-thread busy / script / style / layout ms (CDP Performance metrics),
# long tasks, frames, and the long-animation-frame scripts that cost most
# (with the source line behind each, --map). Built from the 2026-12-31 Agy
# frame-drop hunt: docs/web-jank.md.
#
#   scripts/dev/web-jank-probe.sh [--reply FILE] [--runs N] [--cpu N]
#       [--secs N] [--browser playwright|ego] [--map] [--out DIR] [--keep]
#
# --reply    markdown of the reply (default: a ~5000-character sample with
#            headings, lists, code and links, the shape of an Agy reply)
# --runs     runs on the same stack (default 2: one run is noise)
# --cpu      CPU slowdown, CDP Emulation.setCPUThrottlingRate (default 6,
#            about a mid-range phone against this desktop)
# --secs     seconds measured from the page settling (default 20)
# --browser  playwright (default: headless Chromium, 1x pixel ratio — a
#            3.5x surface without a GPU painted no frames) or ego (the
#            WezDeck browser, Windows GPU, a visible task space「wezdeck
#            卡顿」; keep it in front — a hidden page shows the reply whole)
# --map      build the same sources with sourcemaps (cached by source
#            fingerprint) and name each script's source line
# --keep     keep the stack's temp dir (transcript, relay log) for a look
#
# Compare before / after a change on the same machine and load: style ms,
# frames and long tasks move together when the change matters. Exit 0 = ran,
# 2 = setup, or this browser paints no frames (docs/web-jank.md, Traps).
# One `category=web_jank` row per run.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
lib="$here/web-jank-probe"
reply='' runs=2 cpu=6 secs=20 browser=playwright map=0 out='' keep=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --reply) reply=$2; shift 2 ;;
    --runs) runs=$2; shift 2 ;;
    --cpu) cpu=$2; shift 2 ;;
    --secs) secs=$2; shift 2 ;;
    --browser) browser=$2; shift 2 ;;
    --map) map=1; shift ;;
    --out) out=$2; shift 2 ;;
    --keep) keep=1; shift ;;
    -h|--help) sed -n '2,31p' "$0"; exit 0 ;;
    *) echo "web-jank-probe: unknown argument $1" >&2; exit 2 ;;
  esac
done
case "$browser" in playwright|ego) ;; *) echo "web-jank-probe: --browser playwright|ego" >&2; exit 2 ;; esac
[[ -z "$reply" || -f "$reply" ]] || { echo "web-jank-probe: no file $reply" >&2; exit 2; }
if [[ "$browser" == ego ]]; then
  command -v ego-browser >/dev/null || { echo "web-jank-probe: ego-browser not on PATH" >&2; exit 2; }
fi

out="${out:-${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/web-jank/$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$out"
work="$(mktemp -d /tmp/wd-jank-XXXX)"
stack_dir="$work/stack" home="$work/home" tree="$work/tree" sock="$work/agent.sock"
mkdir -p "$stack_dir" "$home" "$tree" "$work/bin" "$work/served"
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
stack_env=(env WEZDECK_TEST_STACK_DIR="$stack_dir" WEZDECK_TEST_STACK_PORT="$port")
bpid=''
cleanup() {
  [[ -z "$bpid" ]] || kill "$bpid" 2>/dev/null || true
  "${stack_env[@]}" "$repo/scripts/dev/remote-test-stack.sh" stop >/dev/null 2>&1 || true
  tmux -S "$sock" kill-server 2>/dev/null || true
  if [[ "$keep" == 1 ]]; then echo "kept: $work"; else rm -rf "$work"; fi
}
trap cleanup EXIT

# a new session each run: the page caches a session's messages, and a
# second run on the same id showed the reply as already read (no stream)
projects="$home/.claude/projects/$(printf '%s' "$tree" | sed 's/[^A-Za-z0-9]/-/g')"
mkdir -p "$projects"
mapfile -t ids < <(for ((n = 0; n < runs; n++)); do python3 -c 'import uuid; print(uuid.uuid4())'; done)
# one transcript line in Claude's format (as session-push.cdp.test.ts writes)
line() {
  python3 -I -c 'import json, sys, datetime
role, text, cwd = sys.argv[1:4]
msg = {"role": role, "content": text if role == "user" else [{"type": "text", "text": text}]}
print(json.dumps({"type": role, "cwd": cwd, "message": msg,
  "timestamp": datetime.datetime.now(datetime.UTC).isoformat().replace("+00:00", "Z")}, ensure_ascii=False))' "$@"
}
if [[ -n "$reply" ]]; then
  text="$(cat "$reply")"
else
  text="$(python3 -I -c 'parts = []
for i in range(1, 7):
    items = "\n".join(f"- **要点 {k}**：在 [check-styles.sh](file:///repo/scripts/check-styles.sh#L{k}) 里校验 `space-y-*` 与 `absolute inset-0` 叠加层混用，改用 `flex flex-col gap-*`；焦点样式画在元素内部，严格 CSP 的应用不用 `data:` 图片。" for k in range(1, 8))
    parts.append(f"### {i}. 第 {i} 部分\n\n{items}\n\n---")
print("\n\n".join(parts))')"
fi

# every run's history before the stack starts: a transcript created after
# the relay came up was not picked up (2026-12-31)
for id in "${ids[@]}"; do
  { line user "先看看这几个 app" "$tree"; line assistant "好的，我先扫一遍。" "$tree"; line user "继续" "$tree"; } >"$projects/$id.jsonl"
done

echo "web-jank-probe: starting an own test stack on :$port (reuses the web build when current)…"
"${stack_env[@]}" "$repo/scripts/dev/remote-test-stack.sh" start --home "$home" >"$out/stack.log" 2>&1 || {
  echo "web-jank-probe: stack failed to start; see $out/stack.log" >&2; exit 2; }
base="http://127.0.0.1:$port"
ln -s "$(command -v cat)" "$work/bin/claude"
pane="$(tmux -S "$sock" new-session -d -P -F '#{pane_id}' -s jank -c "$tree" -x 100 -y 20 "$work/bin/claude")"

mapdir=''
if [[ "$map" == 1 ]]; then
  fp="$("$repo/scripts/dev/source-fingerprint.sh" web)"
  mapdir="${XDG_CACHE_HOME:-$HOME/.cache}/wezdeck/web-jank-map/$fp"
  if [[ ! -d "$mapdir/client/assets" ]]; then
    echo "web-jank-probe: building with sourcemaps ($fp)…"
    rm -rf "$mapdir"
    # the Cloudflare plugin points web/.wrangler/deploy/config.json at the
    # last build's worker: left at this one, every test stack's preview
    # served the sourcemap build instead of web/dist (2026-12-31)
    deploy="$repo/web/.wrangler/deploy/config.json"
    saved="$(cat "$deploy" 2>/dev/null || true)"
    rc=0
    (cd "$repo/web" && corepack pnpm exec vite build --configLoader runner --sourcemap \
      --outDir "$mapdir" >"$out/map-build.log" 2>&1) || rc=$?
    if [[ -n "$saved" ]]; then printf '%s' "$saved" >"$deploy"; else rm -f "$deploy"; fi
    [[ "$rc" == 0 ]] || { echo "web-jank-probe: sourcemap build failed; see $out/map-build.log" >&2; exit 2; }
  fi
fi

if [[ "$browser" == ego ]]; then dpr=3; else dpr=1; fi
profile=''
if [[ "$browser" == ego ]]; then
  profile="$("${WEZDECK_REPO:-$repo}/scripts/runtime/browser-profile.sh" resolve --anon 2>/dev/null | jq -r '.backend_profile // empty' || true)"
fi
cfg="$(jq -n --arg base "$base" --argjson cpu "$cpu" --argjson secs "$secs" \
  --argjson dpr "$dpr" --arg profile "$profile" --arg web "$repo/web" \
  '{base:$base, token:"dev-client-token", cpu:$cpu, secs:$secs, w:390, h:844,
    dpr:$dpr, space:"wezdeck 卡顿", profile:(if $profile == "" then null else $profile end), web:$web}')"
script="$work/run.mjs"
# ms from launch until the reply lands: the page loads and settles first
lead=30000

: >"$out/runs.jsonl"
for ((n = 1; n <= runs; n++)); do
  log="$out/run-$n.log"
  id="${ids[n - 1]}" transcript="$projects/${ids[n - 1]}.jsonl"
  python3 -I - "$stack_dir/attention.json" "$id" "$sock" "$pane" <<'PY'
import json, sys, time
path, sid, sock, pane = sys.argv[1:]
now = int(time.time() * 1000)
json.dump({"entries": {sid: dict(session_id=sid, status="running", agent_name="claude",
    tmux_socket=sock, tmux_session="jank", tmux_pane=pane, ts=now, turn_started=now)},
    "recent": []}, open(path, "w"))
PY
  epoch=$(( $(date +%s%3N) + lead ))
  { printf 'const CFG = %s\n' "$(jq -c --argjson epoch "$epoch" --arg id "$id" '. + {epoch: $epoch, id: $id}' <<<"$cfg")"
    cat "$here/repro-session/head-$browser.mjs" "$lib/body.mjs"; } >"$script"
  if [[ "$browser" == ego ]]; then
    timeout $((secs + 120)) ego-browser nodejs <"$script" >"$log" 2>&1 &
  else
    (cd "$work" && timeout $((secs + 120)) node "$script" >"$log" 2>&1) &
  fi
  bpid=$!
  # on the epoch, while the page records (ego prints only once it exits)
  while (( $(date +%s%3N) < epoch )); do
    kill -0 "$bpid" 2>/dev/null || break
    sleep 0.2
  done
  line assistant "$text" "$tree" >>"$transcript"
  wait "$bpid" || true; bpid=''
  if grep -q '^X ' "$log"; then
    echo "web-jank-probe: this browser paints no frames ($(sed -n 's/^X //p' "$log")) — docs/web-jank.md#traps-each-cost-hours-on-2026-12-31; --browser ego, or unset WAYLAND_DISPLAY and DISPLAY" >&2
    exit 2
  fi
  r="$(sed -n 's/^R //p' "$log" | tail -1)"
  [[ -n "$r" ]] || { echo "web-jank-probe: run $n gave no result; see $log" >&2; tail -5 "$log" >&2; exit 2; }
  if [[ -n "$mapdir" ]]; then
    for f in $(jq -r '.top[].file // empty' <<<"$r" | sort -u); do
      [[ -f "$work/served/$f" ]] || curl -sf "$base/assets/$f" -o "$work/served/$f" || true
    done
    r="$(node "$lib/map.cjs" "$repo/web" "$work/served" "$mapdir/client/assets" <<<"$r")"
  fi
  echo "$r" >>"$out/runs.jsonl"
  jq -r --arg n "$n" '"run \($n): busy \(.busyMs) ms = script \(.scriptMs) + style \(.styleMs) (\(.styles)×) + layout \(.layoutMs) (\(.layouts)×); long tasks \(.longtaskMs) ms; frames \(.frames) (>50 ms: \(.gaps50), p95 \(.p95) ms); streamed \(.streamed), reply at \(.arrivedMs) ms, \(.visible)",
    (.top[] | "   \(.ms) ms (forced layout \(.forced)) \(.invoker) \(.fn // "") \(.source // "\(.file):\(.pos)")")' <<<"$r"
  [[ "$(jq -r .streamed <<<"$r")" == true ]] || echo "   (the reply did not stream: a hidden ego window, or the page was late (late=$(jq .late <<<"$r")) — numbers are not comparable)"
  # shellcheck source=/dev/null
  source "$repo/scripts/runtime/runtime-log-lib.sh"
  runtime_log_info web_jank "jank probe run" run="$n" browser="$browser" cpu="$cpu" \
    busy_ms="$(jq .busyMs <<<"$r")" style_ms="$(jq .styleMs <<<"$r")" \
    frames="$(jq .frames <<<"$r")" streamed="$(jq .streamed <<<"$r")" out="$out" || true
done
echo "out: $out"
