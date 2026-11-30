#!/usr/bin/env bash
set -euo pipefail

profiles="$(lark-cli profile list)"
count="$(jq '[.[] | select(.active == true)] | length' <<<"$profiles")"
if [[ "$count" != 1 ]]; then
  printf 'lark-contacts: expected exactly one active lark-cli profile\n' >&2
  exit 1
fi
profile="$(jq -r '.[] | select(.active == true) | .name' <<<"$profiles")"
status="$(lark-cli auth status --json --verify --profile "$profile" 2>/dev/null)" || {
  printf 'lark-contacts: active profile has no verified user login\n' >&2
  exit 1
}
if ! jq -e '.verified == true and .identities.user.status == "ready" and ((.identities.user.openId // "") | startswith("ou_"))' <<<"$status" >/dev/null; then
  printf 'lark-contacts: active profile has no verified user login\n' >&2
  exit 1
fi
open_id="$(jq -r '.identities.user.openId' <<<"$status")"
if [[ ! "$open_id" =~ ^ou_[A-Za-z0-9_]+$ ]]; then
  printf 'lark-contacts: unexpected user identity format\n' >&2
  exit 1
fi

dir="${SHELL_ENV_DIR:-$HOME/.config/shell-env.d}"
file="$dir/wezdeck-lark-contacts.env"
if [[ -e "$file" ]]; then
  printf 'lark-contacts: private config already exists; leaving it untouched\n' >&2
  exit 1
fi
mkdir -p "$dir"
umask 077
tmp="$(mktemp "$dir/.wezdeck-lark-contacts.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
{
  printf '# WezDeck optional contacts: pinned to the current lark-cli user profile\n'
  printf 'WEZDECK_LARK_CONTACTS_PROFILE=%q\n' "$profile"
  printf 'WEZDECK_LARK_CONTACTS_EXPECTED_OPEN_ID=%q\n' "$open_id"
  printf 'WEZDECK_LARK_CONTACTS_DEVICE_IDS=%q\n' '*'
} >"$tmp"
chmod 600 "$tmp"
ln "$tmp" "$file"
printf 'lark-contacts: configured current user for all approved Web devices\n'
