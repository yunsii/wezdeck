#!/usr/bin/env bash
set -euo pipefail

plugin_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$plugin_dir/../../../scripts/runtime/runtime-env-lib.sh"
runtime_env_load_managed

IFS= read -r query || true
profile="${WEZDECK_LARK_CONTACTS_PROFILE:-}"
if [[ -z "$profile" ]]; then
  printf '{"ok":false,"error":"lark contact profile is not configured"}\n'
  exit 0
fi
if [[ -z "${query//[[:space:]]/}" || ${#query} -lt 2 ]]; then
  printf '{"ok":true,"items":[]}\n'
  exit 0
fi

raw="$(lark-cli contact +search-user \
  --query "$query" \
  --lang en_us \
  --as user \
  --profile "$profile" \
  --page-size 10 \
  --format json)"

fallback_ids="$(jq -r '
  [(.data.users // [])[] | select((.localized_name // "") == "" or ((.localized_name // "") | startswith("ou_"))) | .open_id]
  | map(select(. != null and . != "")) | join(",")
' <<<"$raw")"
fallback='{"ok":true,"data":{"users":[]}}'
if [[ -n "$fallback_ids" ]]; then
  fallback="$(lark-cli contact +search-user \
    --user-ids "$fallback_ids" \
    --as user \
    --profile "$profile" \
    --format json)"
fi

jq -cn --argjson primary "$raw" --argjson fallback "$fallback" '
  if $primary.ok != true then {ok:false}
  else
    ($fallback.data.users // [] | map({key:.open_id, value:.localized_name}) | from_entries) as $names
    | {ok:true, items: [($primary.data.users // [])[] |
        . as $user
        | (if (.localized_name // "") != "" and ((.localized_name // "") | startswith("ou_") | not)
           then .localized_name else ($names[.open_id] // .name // "") end) as $name
        | select($name != "" and ($name | startswith("ou_") | not))
        | {
            name: $name,
            email: ($user.enterprise_email // $user.email // ""),
            department: ($user.department // "")
          }
      ]}
  end
'
