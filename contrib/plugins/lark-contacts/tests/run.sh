#!/usr/bin/env bash
set -euo pipefail

plugin="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat >"$tmp/lark-cli" <<'EOF'
#!/usr/bin/env bash
case " $* " in
  *" auth status "*)
    printf '%s\n' '{"verified":true,"identities":{"user":{"status":"ready","openId":"ou_owner"}}}'
    ;;
  *" --user-ids "*)
    printf '%s\n' '{"ok":true,"data":{"users":[{"open_id":"ou_private2","localized_name":"张三"}]}}'
    ;;
  *)
    printf '%s\n' '{"ok":true,"data":{"users":[{"open_id":"ou_private1","localized_name":"Alice","enterprise_email":"alice@example.com","department":"Engineering"},{"open_id":"ou_private2","localized_name":"ou_private2","department":"Product"}]}}'
    ;;
esac
EOF
chmod 700 "$tmp/lark-cli"
actual="$(printf 'ali\n' | PATH="$tmp:$PATH" WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_PROFILE=owner "$plugin/bin/suggest.sh")"
jq -e '.ok == true and (.items | length) == 2 and .items[0].name == "Alice" and .items[0].email == "alice@example.com" and .items[1].name == "张三" and (tostring | contains("ou_private") | not)' <<<"$actual" >/dev/null
status="$(PATH="$tmp:$PATH" WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_PROFILE=owner WEZDECK_LARK_CONTACTS_EXPECTED_OPEN_ID=ou_owner "$plugin/bin/status.sh")"
jq -e '.ok == true' <<<"$status" >/dev/null
allow="$(printf 'device-a\n' | WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_DEVICE_IDS=device-a "$plugin/bin/allow.sh")"
jq -e '.ok == true' <<<"$allow" >/dev/null
deny="$(printf 'device-b\n' | WEZDECK_REPO_ROOT="$tmp" SHELL_ENV_DIR="$tmp" WEZDECK_LARK_CONTACTS_DEVICE_IDS=device-a "$plugin/bin/allow.sh")"
jq -e '.ok == false' <<<"$deny" >/dev/null
printf 'PASS lark-contacts suggest\n'
