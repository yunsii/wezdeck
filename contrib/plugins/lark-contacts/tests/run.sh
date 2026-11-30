#!/usr/bin/env bash
set -euo pipefail

plugin="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat >"$tmp/lark-cli" <<'EOF'
#!/usr/bin/env bash
case " $* " in
  *" profile list "*)
    printf '%s\n' '[{"name":"owner","active":true,"user":true}]'
    ;;
  *" auth status "*)
    printf '%s\n' '{"verified":true,"identities":{"user":{"status":"ready","openId":"ou_owner"}}}'
    ;;
  *" api GET "*)
    printf '%s\n' '{"ok":true,"data":{"items":[{"open_id":"ou_private1","name":"爱丽丝","en_name":"Alice","nickname":"Ally"},{"open_id":"ou_private2","name":"张三","en_name":"","nickname":"Gavin"},{"open_id":"ou_private3","name":"李四","en_name":"","nickname":"小李"}]}}'
    ;;
  *)
    printf '%s\n' '{"ok":true,"data":{"users":[{"open_id":"ou_private1","localized_name":"爱丽丝","enterprise_email":"alice@example.com","department":"Engineering"},{"open_id":"ou_private2","localized_name":"张三","department":"Product"},{"open_id":"ou_private3","localized_name":"李四","department":"Design"}]}}'
    ;;
esac
EOF
chmod 700 "$tmp/lark-cli"
actual="$(printf 'ali\n' | PATH="$tmp:$PATH" WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_PROFILE=owner "$plugin/bin/suggest.sh")"
jq -e '.ok == true and (.items | length) == 3 and .items[0].name == "Alice" and .items[0].default_name == "爱丽丝" and .items[0].email == "alice@example.com" and .items[1].name == "Gavin" and .items[1].default_name == "张三" and .items[2].name == "李四" and (tostring | contains("ou_private") | not)' <<<"$actual" >/dev/null
status="$(PATH="$tmp:$PATH" WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_PROFILE=owner WEZDECK_LARK_CONTACTS_EXPECTED_OPEN_ID=ou_owner "$plugin/bin/status.sh")"
jq -e '.ok == true' <<<"$status" >/dev/null
allow="$(printf 'device-a\n' | WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_DEVICE_IDS=device-a "$plugin/bin/allow.sh")"
jq -e '.ok == true' <<<"$allow" >/dev/null
deny="$(printf 'device-b\n' | WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_DEVICE_IDS=device-a "$plugin/bin/allow.sh")"
jq -e '.ok == false' <<<"$deny" >/dev/null
all="$(printf 'device-b\n' | WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_DEVICE_IDS='*' "$plugin/bin/allow.sh")"
jq -e '.ok == true' <<<"$all" >/dev/null
mkdir "$tmp/private"
PATH="$tmp:$PATH" SHELL_ENV_DIR="$tmp/private" "$plugin/bin/configure.sh" >/dev/null
[[ "$(stat -c %a "$tmp/private/wezdeck-lark-contacts.env")" == 600 ]]
grep -q 'WEZDECK_LARK_CONTACTS_DEVICE_IDS=\\\*' "$tmp/private/wezdeck-lark-contacts.env"
if PATH="$tmp:$PATH" SHELL_ENV_DIR="$tmp/private" "$plugin/bin/configure.sh" >/dev/null 2>&1; then
  printf 'configure overwrote an existing private profile binding\n' >&2
  exit 1
fi
printf 'PASS lark-contacts suggest\n'
