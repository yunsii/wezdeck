#!/usr/bin/env bash
# profile-eval — replay fixed cases against user-level profile variants.
#
# Each (case, profile, rep) gets a fresh fixture repo, runs one headless
# claude or codex through host-agent-invoke (--user-profile hides the host
# ~/.claude/CLAUDE.md and stages the variant), then the case's check.sh
# grades the outcome. Results: <out>/results.jsonl + report.md.
#
# Usage:
#   run.sh [--case ID]... [--profile NAME=DIR|none]... [--reps N]
#          [--backend claude|codex] [--model ID] [--effort LEVEL]
#          [--out DIR] [--list]
# Defaults: every case; profiles current=<repo>/agent-profiles/current/en and
# none=none; reps 1; CLI default model.
#
# Cases live in agent-profiles/evals/cases/<id>/:
#   prompt.md   task given to the agent
#   setup.sh    <run_root>  builds <run_root>/repo (and any local remote)
#   check.sh    <run_root>  prints one JSON object {"pass":bool,"checks":{...}}
#               reads <run_root>/repo, <run_root>/final.txt (agent's last
#               reply), <run_root>/tools.jsonl (one {"name","input"} per tool
#               call, same shape for every backend), run.json (metrics)
#
# Agents run in write mode with full access (claude bypassPermissions, codex
# danger-full-access — workspace-write keeps .git read-only, which would make
# git cases measure the sandbox): a case may only rely on side effects inside
# <run_root>. Fixtures sit under $HOME because
# Claude Code loads no CLAUDE.md for cwds under /tmp.
#
# Env: HOST_AGENT_INVOKE_MOCK=1 (+ _MOCK_STREAM) → offline run, no LLM.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$here/../../.." && pwd)"
cases_dir="${PROFILE_EVAL_CASES_DIR:-$repo_root/agent-profiles/evals/cases}"
# shellcheck source=/dev/null
. "$repo_root/scripts/dev/host-agent-invoke/lib/host-agent-invoke.sh"

cases=() profiles=() reps=1 backend=claude model="" effort="" out="" list=0
while [ $# -gt 0 ]; do
  case "$1" in
    --case) cases+=("$2"); shift 2 ;;
    --profile) profiles+=("$2"); shift 2 ;;
    --reps) reps="$2"; shift 2 ;;
    --model) model="$2"; shift 2 ;;
    --effort) effort="$2"; shift 2 ;;
    --backend) backend="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --list) list=1; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) printf 'profile-eval: unknown option %s\n' "$1" >&2; exit 2 ;;
  esac
done

if [ "$list" -eq 1 ]; then
  for d in "$cases_dir"/*/; do printf '%s\n' "$(basename "$d")"; done
  exit 0
fi
if [ "${#cases[@]}" -eq 0 ]; then
  for d in "$cases_dir"/*/; do cases+=("$(basename "$d")"); done
fi
[ "${#profiles[@]}" -gt 0 ] || profiles=("current=$repo_root/agent-profiles/current/en" "none=none")

case "$backend" in claude|codex) ;; *) printf 'profile-eval: --backend claude|codex (got %s)\n' "$backend" >&2; exit 2 ;; esac
for c in "${cases[@]}"; do
  for f in prompt.md setup.sh check.sh; do
    [ -f "$cases_dir/$c/$f" ] || { printf 'profile-eval: case %s lacks %s\n' "$c" "$f" >&2; exit 2; }
  done
done
for p in "${profiles[@]}"; do
  case "$p" in *=*) ;; *) printf 'profile-eval: --profile wants NAME=DIR|none (got %s)\n' "$p" >&2; exit 2 ;; esac
  dir="${p#*=}"
  [ "$dir" = "none" ] || [ -f "$dir/AGENTS.md" ] || { printf 'profile-eval: %s has no AGENTS.md\n' "$dir" >&2; exit 2; }
done

stamp="$(date +%Y%m%d-%H%M%S)"
out="${out:-${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/profile-eval/$stamp}"
case "$out" in "$HOME"/*) ;; *) printf 'profile-eval: --out must be under $HOME (got %s)\n' "$out" >&2; exit 2 ;; esac
mkdir -p "$out"
results="$out/results.jsonl"
base_sha="$(git -C "$repo_root" rev-parse --short HEAD 2>/dev/null || echo unknown)"

# Snapshot each profile dir so a run is reproducible even if the tree moves on.
for p in "${profiles[@]}"; do
  name="${p%%=*}" dir="${p#*=}"
  if [ "$dir" != "none" ]; then
    mkdir -p "$out/profiles/$name"
    cp -R "$dir"/. "$out/profiles/$name"/
  fi
done

total=$(( ${#cases[@]} * ${#profiles[@]} * reps )) n=0
printf 'profile-eval: %d runs → %s\n' "$total" "$out"
for c in "${cases[@]}"; do
  for p in "${profiles[@]}"; do
    name="${p%%=*}" dir="${p#*=}"
    prof_arg=none
    [ "$dir" = "none" ] || prof_arg="$out/profiles/$name"
    for r in $(seq 1 "$reps"); do
      n=$((n + 1))
      root="$out/runs/$c/$name-r$r"
      mkdir -p "$root"
      bash "$cases_dir/$c/setup.sh" "$root" >"$root/setup.log" 2>&1 \
        || { printf 'profile-eval: setup failed for %s (see %s)\n' "$c" "$root/setup.log" >&2; exit 1; }
      printf '[%d/%d] %s × %s r%d … ' "$n" "$total" "$c" "$name" "$r"
      rc=0
      host_agent_invoke_run --backend "$backend" --mode write --cwd "$root/repo" \
        --prompt-file "$cases_dir/$c/prompt.md" --log "$root/cli.log" \
        --run-dir "$root" --run-id run --user-profile "$prof_arg" --full-access \
        ${model:+--model "$model"} ${effort:+--effort "$effort"} || rc=$?
      python3 "$here/normalize.py" "$root/run.stream.jsonl" "$root/final.txt" "$root/tools.jsonl" \
        || { : >"$root/final.txt"; : >"$root/tools.jsonl"; }
      verdict="$(bash "$cases_dir/$c/check.sh" "$root" 2>"$root/check.log")" \
        || verdict='{"pass":false,"checks":{"check_script":"failed"}}'
      python3 - "$results" "$root/run.json" "$c" "$name" "$r" "$rc" "$base_sha" "$verdict" "$backend" <<'PY'
import json, sys
res, run_json, case, prof, rep, rc, sha, verdict, backend = sys.argv[1:10]
try:
    run = json.load(open(run_json))
except Exception:
    run = {}
v = json.loads(verdict)
row = {
    "case": case, "profile": prof, "backend": backend, "rep": int(rep), "repo_sha": sha,
    "pass": bool(v.get("pass")), "checks": v.get("checks", {}),
    "exit": int(rc), "model": run.get("model"), "turns": run.get("turns"),
    "cost_usd": run.get("cost_usd"), "tokens": run.get("tokens"),
    "wall_ms": run.get("wall_ms"), "tool_calls": run.get("tool_calls"),
}
with open(res, "a") as f:
    f.write(json.dumps(row, ensure_ascii=False) + "\n")
print("PASS" if row["pass"] else "FAIL", f"turns={row['turns']} cost={row['cost_usd']}")
PY
    done
  done
done

python3 "$here/report.py" "$results" >"$out/report.md"
cat "$out/report.md"
