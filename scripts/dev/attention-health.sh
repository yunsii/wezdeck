#!/usr/bin/env bash
# Read-only health check for the shared Agent state consumed by Web and relay.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../.." && pwd -P)"
# shellcheck disable=SC1091
source "$repo_root/scripts/runtime/attention-state-lib.sh"

quiet=0
json=0
while (($#)); do
  case "$1" in
    --quiet) quiet=1 ;;
    --json) json=1 ;;
    -h|--help)
      printf 'usage: %s [--quiet] [--json]\n' "$0"
      exit 0
      ;;
    *) printf 'attention-health: unknown arg: %s\n' "$1" >&2; exit 2 ;;
  esac
  shift
done
command -v jq >/dev/null 2>&1 || {
  printf 'attention-health: jq is required\n' >&2
  exit 2
}

attention_path="$(attention_state_path)"
entries=0 running=0 waiting=0 done=0 malformed=0
malformed_ids='-'
warnings=()
if [[ -f "$attention_path" ]]; then
  if summary="$(jq -er '
    (.entries // {}) as $entries
    | ($entries | to_entries | map(select((.value | type) != "object" or ((.value.tmux_pane // "") == "")) | .key) | sort) as $bad
    | [($entries | length), ([$entries[] | select(.status == "running")] | length),
       ([$entries[] | select(.status == "waiting")] | length),
       ([$entries[] | select(.status == "done")] | length),
       ($bad | length), (if ($bad | length) > 0 then ($bad[:5] | join(",")) else "-" end)]
    | @tsv
  ' "$attention_path" 2>/dev/null)"; then
    IFS=$'\t' read -r entries running waiting done malformed malformed_ids <<< "$summary"
    if (( malformed > 0 )); then
      warnings+=("attention.json has ${malformed} malformed entry(ies) missing tmux_pane (e.g. ${malformed_ids}) — run attention_state_prune_malformed_entries")
    fi
  else
    warnings+=("attention.json is invalid at ${attention_path}")
  fi
else
  warnings+=("attention.json missing at ${attention_path}")
fi

status=healthy rc=0
if ((${#warnings[@]})); then status=warning rc=1; fi

if ((json)); then
  warnings_json='[]'
  for warning in "${warnings[@]}"; do
    warnings_json="$(jq -cn --argjson list "$warnings_json" --arg item "$warning" '$list + [$item]')"
  done
  jq -n --arg status "$status" --arg path "$attention_path" \
    --argjson entries "$entries" --argjson running "$running" \
    --argjson waiting "$waiting" --argjson done "$done" \
    --argjson malformed "$malformed" --argjson warnings "$warnings_json" \
    '{status:$status, attention_path:$path,
      entries:{total:$entries,running:$running,waiting:$waiting,done:$done,malformed:$malformed},
      warnings:$warnings}'
elif ((quiet)); then
  printf 'attention-health status=%s entries=%s\n' "$status" "$entries"
  if ((${#warnings[@]})); then printf '  %s\n' "${warnings[@]}"; fi
else
  printf 'attention-health status=%s\n  attention: %s\n' "$status" "$attention_path"
  printf '  entries=%s running=%s waiting=%s done=%s malformed=%s\n' \
    "$entries" "$running" "$waiting" "$done" "$malformed"
  if ((${#warnings[@]})); then
    printf 'warnings:\n'
    printf '  - %s\n' "${warnings[@]}"
  fi
fi
exit "$rc"
