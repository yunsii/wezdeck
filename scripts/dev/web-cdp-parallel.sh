#!/usr/bin/env bash
# Run Web cdp test files across N isolated test stacks at once.
#
#   scripts/dev/web-cdp-parallel.sh [-j N] [--all] [--keep] [tests/x.cdp.test.ts ...]
#
# The cdp files share one stack (attention, devices, session store, relay),
# so one vitest runs them one after another: 77 files took ~10 min. Here
# each shard gets its own stack (remote-test-stack.sh: own port, own state
# dir, own Durable Object state via WEZDECK_WRANGLER_STATE) built from one
# `vite build`, and the files are dealt to shards longest first by their
# last measured durations, so the shards finish together. No file runs in
# two stacks; a file's own tests keep their order.
#
# No files: the core tier (`// tier: core`, the hard cross-cutting scenarios
# — the full gate, ~2-3 min); --all: every web/tests/*.cdp.test.ts. Single-
# page scenarios run when a change selects them (web-affected-tests.sh).
# -j defaults to $WEZDECK_CDP_JOBS or 4.
# Files that failed on ERR_NETWORK_CHANGED (the network flapped) run once
# more on the first stack before the stacks stop (not when the sources
# changed during the run: those stacks serve the old build). Exit 1 when anything failed,
# or when the core gate ran past its budget (WEZDECK_CDP_BUDGET_S, 300 s).
#
# Leaves a run dir (~/.local/state/wezdeck/cdp-runs/<id>/) with each shard's
# log, vitest JSON and summary.json (wall time per shard, failed tests), and
# updates the duration table the next run deals by
# (~/.cache/wezdeck/cdp-durations.json). docs/remote-access.md "Testing
# locally" has the why.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
JOBS="${WEZDECK_CDP_JOBS:-4}"
KEEP=0
ALL=0
CORE_GATE=0
files=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -j) JOBS="$2"; shift 2 ;;
    -j*) JOBS="${1#-j}"; shift ;;
    --keep) KEEP=1; shift ;;
    --all) ALL=1; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) files+=("${1#web/}"); shift ;;
  esac
done
if ((${#files[@]} == 0)); then
  if ((ALL)); then
    mapfile -t files < <(cd "$REPO/web" && printf '%s\n' tests/*.cdp.test.ts)
  else
    mapfile -t files < <(cd "$REPO/web" && grep -l '^// tier: core' tests/*.cdp.test.ts)
    CORE_GATE=1
  fi
fi
((JOBS < 1)) && JOBS=1
((JOBS > ${#files[@]})) && JOBS=${#files[@]}

RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
OUT="${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/cdp-runs/$RUN_ID"
DURATIONS="${XDG_CACHE_HOME:-$HOME/.cache}/wezdeck/cdp-durations.json"
mkdir -p "$OUT" "$(dirname "$DURATIONS")"
T0=$SECONDS
say() { printf '[%3ds] %s\n' $((SECONDS - T0)) "$*"; }

# A port for one stack, in 4100-4990 (copies of this script from before the
# locks probe 3100-3990 and ignore them), held for the whole run by a lock file: runs side by
# side (another session, the release's async verify) probed the same free
# port before either bound it, and one shard then tested the other's build
# (2026-12-01). The lock fd stays open in this shell (and the stack's
# children inherit it) until the run ends. Then the usual checks: no WSL
# process listens there and no other test stack serves it. Under WSL
# mirrored networking an unused port times out rather than refusing, and a
# Windows process can hold one `ss` never lists; the stack's own `start`
# refuses a served port and vite's --strictPort a bound one. Sets $port.
LOCKS="${XDG_RUNTIME_DIR:-/tmp}/wezdeck-cdp-ports"
mkdir -p "$LOCKS"
port=''
free_port() {
  local p fd
  for ((p = 4100; p < 4990; p += 10)); do
    exec {fd}>"$LOCKS/$p.lock"
    if ! flock -n "$fd"; then
      exec {fd}>&-
      continue
    fi
    if ss -ltnH "sport = :$p" 2>/dev/null | grep -q . ||
      curl -sf -o /dev/null -m 1 "http://127.0.0.1:$p/build.json"; then
      exec {fd}>&-
      continue
    fi
    port="$p"
    return 0
  done
  echo "no free port in 4100-4990" >&2
  return 1
}

ports=() dirs=()
for ((i = 0; i < JOBS; i++)); do
  free_port
  ports+=("$port")
  # short: unix socket paths cap at 108 bytes (remote-test-stack.sh)
  dirs+=("/tmp/wdkp-$$-$i")
done

stack() { # i cmd...
  local i="$1"
  shift
  WEZDECK_TEST_STACK_PORT="${ports[$i]}" WEZDECK_TEST_STACK_DIR="${dirs[$i]}" \
    bash "$REPO/scripts/dev/remote-test-stack.sh" "$@"
}
cleanup() {
  ((KEEP)) && { say "stacks kept: ${ports[*]} (${dirs[*]})"; return; }
  for ((i = 0; i < ${#ports[@]}; i++)); do
    stack "$i" stop >/dev/null 2>&1 || true
    rm -rf "${dirs[$i]}"
  done
}
trap cleanup EXIT

# keep a failed stack's own logs in the run dir: cleanup deletes its state
keep_logs() {
  local i="$1" f
  for f in relay.out vite.log build.log relay-build.log; do
    [[ -f "${dirs[$i]}/$f" ]] && cp "${dirs[$i]}/$f" "$OUT/stack-$i.$f"
  done
  return 0
}
# stack 0 builds the web and the relay if they are stale; the rest find
# both current and only start their own preview + relay, side by side
say "stack 0 on :${ports[0]} (builds if the sources changed)"
stack 0 start >"$OUT/stack-0.log" 2>&1 || {
  keep_logs 0
  cat "$OUT/stack-0.log" >&2
  exit 1
}
pids=()
for ((i = 1; i < JOBS; i++)); do
  stack "$i" start >"$OUT/stack-$i.log" 2>&1 &
  pids+=($!)
done
for ((i = 1; i < JOBS; i++)); do
  wait "${pids[$((i - 1))]}" && continue
  # one retry on another port: a Windows process may hold this one (WSL
  # mirrored networking), or the relay missed its 10 s connect window
  keep_logs "$i"
  say "stack $i on :${ports[$i]} failed ($(tail -1 "$OUT/stack-$i.log")); retrying"
  stack "$i" stop >/dev/null 2>&1 || true
  free_port
  ports[i]="$port"
  stack "$i" start >"$OUT/stack-$i.log" 2>&1 || {
    keep_logs "$i"
    cat "$OUT/stack-$i.log" >&2
    exit 1
  }
done
# each stack must serve this checkout's build: a script or stack that takes
# ports without the locks (an old copy, a hand-started stack) can still win
# a port between our probe and our bind — then our tests would run against
# its build and relay. Restart such a stack once on another port.
want="$("$REPO/scripts/dev/source-fingerprint.sh" web)"
want_relay="$("$REPO/scripts/dev/source-fingerprint.sh" native/wezdeck-host)"
served_id() { curl -sf -m 2 "http://127.0.0.1:$1/build.json" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("buildId",""))' 2>/dev/null || true; }
for ((i = 0; i < JOBS; i++)); do
  got="$(served_id "${ports[$i]}")"
  [[ "$got" == "$want" ]] && continue
  say "stack $i on :${ports[$i]} serves ${got:-nothing}, not $want (port taken by another stack); moving it"
  stack "$i" stop >/dev/null 2>&1 || true
  free_port
  ports[i]="$port"
  stack "$i" start >"$OUT/stack-$i.log" 2>&1 || { keep_logs "$i"; cat "$OUT/stack-$i.log" >&2; exit 1; }
  got="$(served_id "${ports[$i]}")"
  [[ "$got" == "$want" ]] || { echo "stack $i on :${ports[$i]} still serves ${got:-nothing}" >&2; exit 1; }
done
say "$JOBS stacks up: ${ports[*]}"

# deal the files: longest first onto the least loaded shard (LPT). Unknown
# files count as the median; the table falls back to vitest's own cache.
mapfile -t plan < <(python3 - "$JOBS" "$DURATIONS" "$REPO/web/node_modules/.vite/vitest" "${files[@]}" <<'PY'
import glob, json, os, statistics, sys
jobs, table, cache, files = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4:]
known = {}
for path in glob.glob(os.path.join(cache, '*', 'results.json')):
    try:
        for name, r in json.load(open(path)).get('results', []):
            known.setdefault(name.split(':', 1)[-1], r.get('duration', 0))
    except Exception:
        pass
try:
    known.update(json.load(open(table)))
except Exception:
    pass
seen = [known[f] for f in files if f in known]
default = statistics.median(seen) if seen else 4000
load = [0.0] * jobs
deal = [[] for _ in range(jobs)]
for f in sorted(files, key=lambda f: -known.get(f, default)):
    i = load.index(min(load))
    load[i] += known.get(f, default)
    deal[i].append(f)
for i, fs in enumerate(deal):
    print(f"{i}\t{round(load[i] / 1000)}\t{' '.join(fs)}")
PY
)

run_shard() { # i files...
  local i="$1"
  shift
  (
    cd "$REPO/web"
    eval "$(grep '^export' "$OUT/stack-$i.log")"
    exec corepack pnpm exec vitest run --configLoader runner \
      --config vitest.cdp.config.ts --reporter=default --reporter=json \
      --outputFile.json="$OUT/shard-$i.json" "$@"
  ) >"$OUT/shard-$i.log" 2>&1
}

pids=()
for line in "${plan[@]}"; do
  IFS=$'\t' read -r i est list <<<"$line"
  read -r -a fs <<<"$list"
  say "shard $i: ${#fs[@]} files, ~${est}s by the table"
  (rc=0; run_shard "$i" "${fs[@]}" || rc=$?; echo "$rc" >"$OUT/shard-$i.exit"; echo $((SECONDS - T0)) >"$OUT/shard-$i.end") &
  pids+=($!)
done
wait "${pids[@]}" || true

# ERR_NETWORK_CHANGED: the network flapped under Chromium, not the code;
# those files get one more run on the first stack (web-affected-tests.sh did the same)
mapfile -t flapped < <(python3 - "$OUT" <<'PY'
import glob, json, sys
for path in glob.glob(f"{sys.argv[1]}/shard-*.json"):
    for r in json.load(open(path)).get('testResults', []):
        text = r.get('message', '') + ''.join(
            ''.join(a.get('failureMessages') or []) for a in r.get('assertionResults', []))
        if r.get('status') == 'failed' and 'ERR_NETWORK_CHANGED' in text:
            print('tests/' + r['name'].split('/tests/', 1)[-1])
PY
)
# sources edited during the run: the stacks still serve the old build, and
# version.setup.ts stops the retry with a stale-stack error that reads like a
# broken test. Say what happened instead; the files stay failed.
if ((${#flapped[@]})) &&
  { [[ "$("$REPO/scripts/dev/source-fingerprint.sh" web)" != "$want" ]] ||
    [[ "$("$REPO/scripts/dev/source-fingerprint.sh" native/wezdeck-host)" != "$want_relay" ]]; }; then
  say "not retrying ${flapped[*]} after ERR_NETWORK_CHANGED: the sources changed during the run; run again"
  flapped=()
fi
if ((${#flapped[@]})); then
  say "retrying ${#flapped[@]} file(s) after ERR_NETWORK_CHANGED: ${flapped[*]}"
  (
    cd "$REPO/web"
    eval "$(grep '^export' "$OUT/stack-0.log")"
    exec corepack pnpm exec vitest run --configLoader runner \
      --config vitest.cdp.config.ts --reporter=default --reporter=json \
      --outputFile.json="$OUT/shard-retry.json" "${flapped[@]}"
  ) >"$OUT/shard-retry.log" 2>&1 || true
fi

python3 - "$OUT" "$DURATIONS" "$JOBS" "$((SECONDS - T0))" "$CORE_GATE" "${WEZDECK_CDP_BUDGET_S:-300}" <<'PY' || status=$?
import glob, json, os, sys
out, table, jobs, wall = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
core_gate = sys.argv[5] == '1'
budget = int(sys.argv[6])
results, shards = {}, []
def load(path):
    try:
        return json.load(open(path))
    except Exception:
        return None
retry = load(f"{out}/shard-retry.json")
for i in range(jobs):
    data = load(f"{out}/shard-{i}.json")
    try:
        end = int(open(f"{out}/shard-{i}.end").read())
    except Exception:
        end = None
    files = 0
    for r in (data or {}).get('testResults', []):
        name = 'tests/' + r['name'].split('/tests/', 1)[-1]
        results[name] = r
        files += 1
    try:
        rc = int(open(f"{out}/shard-{i}.exit").read())
    except Exception:
        rc = None
    shards.append({'shard': i, 'files': files, 'json': data is not None, 'end_s': end, 'exit': rc})
for r in (retry or {}).get('testResults', []):
    results['tests/' + r['name'].split('/tests/', 1)[-1]] = r
try:
    durations = json.load(open(table))
except Exception:
    durations = {}
failed = []
for name, r in sorted(results.items()):
    ms = (r.get('endTime') or 0) - (r.get('startTime') or 0)
    if ms > 0:
        durations[name] = ms
    if r.get('status') != 'passed':
        bad = [a['fullName'] for a in r.get('assertionResults', []) if a.get('status') == 'failed']
        failed.append({'file': name, 'tests': bad or [r.get('message', '')[:200]]})
json.dump(durations, open(table, 'w'), indent=0, sort_keys=True)
# no report, or a non-zero exit that names no failed test (a global setup
# refused the stack, no file ran): the shard did not test anything
missing = [s['shard'] for s in shards
           if not s['json'] or (s['exit'] and not s['files'])]
summary = {'wall_s': wall, 'jobs': jobs, 'files': len(results), 'failed': failed,
           'shards': shards, 'retried': [r['name'] for r in (retry or {}).get('testResults', [])]}
json.dump(summary, open(f"{out}/summary.json", 'w'), indent=1, ensure_ascii=False)
tests = sum(len(r.get('assertionResults', [])) for r in results.values())
print(f"cdp parallel: {len(results)} files, {tests} tests, {len(failed)} file(s) failed, "
      f"{wall}s wall on {jobs} stacks — {out}/summary.json")
for f in failed:
    for t in f['tests']:
        print(f"  FAIL {f['file']} > {t}")
for i in missing:
    print(f"  shard {i} ran no test file — see {out}/shard-{i}.log")
# The full gate's budget (3-5 min, WEZDECK_CDP_BUDGET_S, default 300 s) is a
# gate, not a hint: an over-budget core run fails like a failed test, so the
# suite cannot creep back to 10 min (tests/cdp-conventions.unit.test.ts caps
# its size; this caps its time).
over = core_gate and wall > budget
if over:
    slow = sorted(((durations.get(n, 0), n) for n in results), reverse=True)[:5]
    print(f"  OVER BUDGET: core gate took {wall}s (> {budget}s). Slowest: " +
          ", ".join(f"{n} {round(ms / 1000)}s" for ms, n in slow) +
          " — move a case to a unit test or scenario, or split the file")
summary['over_budget'] = over
json.dump(summary, open(f"{out}/summary.json", 'w'), indent=1, ensure_ascii=False)
sys.exit(1 if failed or missing or over else 0)
PY
exit "${status:-0}"
