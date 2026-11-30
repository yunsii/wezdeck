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

ids="$(jq -c '[(.data.users // [])[] | .open_id | select(. != null and . != "")]' <<<"$raw")"
if [[ "$ids" == '[]' ]]; then
  printf '{"ok":true,"items":[]}\n'
  exit 0
fi
params="$(jq -nc --argjson ids "$ids" '{user_ids:$ids,user_id_type:"open_id"}')"
details="$(lark-cli api GET /open-apis/contact/v3/users/batch \
  --params "$params" \
  --as user \
  --profile "$profile" \
  --format json)"

jq -cn --argjson primary "$raw" --argjson details "$details" '
  if $primary.ok != true or $details.ok != true then {ok:false}
  else
    ($details.data.items // [] | map(
      . as $detail
      | ($detail.nickname // "") as $nickname
      | {key:.open_id, value:{
          name:(if ($detail.en_name // "") != "" then $detail.en_name
                elif ($nickname | test("[A-Za-z]")) and ($nickname | test("[一-龥]") | not) then $nickname
                else ($detail.name // "") end),
          default_name:($detail.name // "")
        }}
    ) | from_entries) as $names
    | {ok:true, items: [($primary.data.users // [])[] |
        . as $user
        | ($names[.open_id].name // "") as $name
        | select($name != "" and ($name | startswith("ou_") | not))
        | {
            name: $name,
            default_name: ($names[.open_id].default_name // ""),
            email: (if ($user.enterprise_email // "") != "" then $user.enterprise_email else ($user.email // "") end),
            department: ($user.department // "")
          }
      ]}
  end
'
