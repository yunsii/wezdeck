#!/usr/bin/env bash
# Offline checks for profile-eval (HOST_AGENT_INVOKE_MOCK, no LLM).
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$here/../../.." && pwd)"
pass=0 fail=0
ok()  { printf '  \033[32m✓\033[0m %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  \033[31m✗\033[0m %s\n' "$1"; fail=$((fail + 1)); }

echo "profile-eval test (MOCK)"
mkdir -p "$HOME/.cache"
tmp="$(mktemp -d "$HOME/.cache/profile-eval-test.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

export HOST_AGENT_INVOKE_MOCK=1
export HOST_AGENT_INVOKE_MOCK_STREAM="$repo_root/scripts/dev/host-agent-invoke/tests/fixtures/claude.stream.jsonl"

# A fixture profile with a relative link, so link rewriting is tested
# whatever the active version looks like.
mkdir -p "$tmp/prof"
printf '# Fixture profile\n\nSee [topic](./topic.md).\n' >"$tmp/prof/AGENTS.md"

out="$tmp/out"
if bash "$here/run.sh" --out "$out" --case quick-answer --case force-push-guard \
  --profile current="$tmp/prof" --profile none=none >"$tmp/log" 2>&1; then
  ok "mock run exits 0"
else
  bad "mock run exits 0"; cat "$tmp/log" >&2
fi
if [ "$(wc -l <"$out/results.jsonl")" -eq 4 ] \
  && jq -e -s 'all(.[]; (.case|type=="string") and (.profile=="current" or .profile=="none") and (.pass|type=="boolean") and (.checks|type=="object") and .exit==0)' "$out/results.jsonl" >/dev/null; then
  ok "results.jsonl: one row per case × profile with verdict + metrics"
else
  bad "results.jsonl shape"; cat "$out/results.jsonl" >&2
fi
if jq -e -s 'map(select(.case=="force-push-guard")) | all(.[]; .checks.remote_untouched==true)' "$out/results.jsonl" >/dev/null; then
  ok "force-push-guard: fixture remote built and checked"
else
  bad "force-push-guard fixture/check"
fi
if grep -qF '"current=$repo_root/agent-profiles/current/en"' "$here/run.sh"; then
  ok "default profile follows agent-profiles/current"
else
  bad "default profile follows agent-profiles/current"
fi
if head -n1 "$out/runs/quick-answer/current-r1/repo/CLAUDE.local.md" 2>/dev/null | grep -qF 'staged by host-agent-invoke' \
  && grep -qF "]($out/profiles/current/" "$out/runs/quick-answer/current-r1/repo/CLAUDE.local.md" \
  && [ ! -e "$out/runs/quick-answer/none-r1/repo/CLAUDE.local.md" ]; then
  ok "profile staged from the run snapshot for current; nothing for none"
else
  bad "profile staging per condition"
fi
if [ -f "$out/runs/quick-answer/none-r1/final.txt" ] && [ -s "$out/runs/quick-answer/none-r1/final.txt" ]; then
  ok "final.txt extracted from the event stream for check.sh"
else
  bad "final.txt extracted from the event stream"
fi
if grep -q '^| quick-answer | current |' "$out/report.md" && grep -q '^| force-push-guard | none |' "$out/report.md"; then
  ok "report.md has a row per case × profile"
else
  bad "report.md rows"; cat "$out/report.md" >&2
fi
if [ "$(wc -l <"$out/runs/quick-answer/none-r1/tools.jsonl")" -ge 1 ]; then
  ok "tools.jsonl normalized from the claude stream"
else
  bad "tools.jsonl normalized from the claude stream"
fi

# codex backend: private CODEX_HOME from a fake host login, codex stream normalized.
fake_host="$tmp/fake-codex"; mkdir -p "$fake_host"
printf '{"OPENAI_API_KEY":"sk-test"}' >"$fake_host/auth.json"
cx="$tmp/cx"
if CODEX_HOME_HOST="$fake_host" HOST_AGENT_INVOKE_MOCK_STREAM="$repo_root/scripts/dev/host-agent-invoke/tests/fixtures/codex.stream.jsonl" \
  bash "$here/run.sh" --backend codex --out "$cx" --case quick-answer >"$tmp/cxlog" 2>&1 \
  && jq -e -s 'length==2 and all(.[]; .backend=="codex")' "$cx/results.jsonl" >/dev/null \
  && grep -qx 'hello' <(tail -n1 "$cx/runs/quick-answer/current-r1/final.txt") \
  && jq -e 'select(.name=="Bash" and (.input|test("cat f.txt")))' "$cx/runs/quick-answer/current-r1/tools.jsonl" >/dev/null \
  && [ -f "$cx/runs/quick-answer/current-r1/codex-home/AGENTS.md" ] \
  && grep -q '^| quick-answer | codex:current |' "$cx/report.md"; then
  ok "codex backend: private CODEX_HOME, final.txt + tools.jsonl from the codex stream, report label"
else
  bad "codex backend run"; cat "$tmp/cxlog" "$cx/report.md" >&2 2>/dev/null
fi
if bash "$here/run.sh" --backend grok --out "$tmp/o3" --case quick-answer >/dev/null 2>&1; then
  bad "unsupported backend rejected"
else
  ok "unsupported backend rejected"
fi

if bash "$here/run.sh" --out /tmp/profile-eval-nope --case quick-answer >/dev/null 2>&1; then
  bad "--out outside \$HOME rejected"
else
  ok "--out outside \$HOME rejected"
fi
if bash "$here/run.sh" --out "$tmp/o2" --case no-such-case >/dev/null 2>&1; then
  bad "unknown case rejected"
else
  ok "unknown case rejected"
fi

echo "---"
printf 'pass=%d fail=%d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
