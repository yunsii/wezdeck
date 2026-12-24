#!/usr/bin/env bash
# Single-shot agent search over the session catalog for `wezdeck-host`
# (session.search.ask, native/wezdeck-host/session_search_ask.go).
# Routes host-CLI invocation exclusively through adversarial-review/lib/provider.sh
# (read-only profile, attention-skip, pane-env strip).
#
# Usage:
#   printf '%s' "$input" | scripts/runtime/session-search-ask.sh [--order <a,b,c>]
#
# Env:
#   WEZDECK_SESSION_ASK_EFFORT         reasoning effort (default: low)
#   WEZDECK_SESSION_ASK_MODEL_CLAUDE   claude model (default: claude-haiku-5-5 — a
#                                      light model: this reads metadata, no code)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
if [ ! -f "$REPO_ROOT/skills/adversarial-review/lib/provider.sh" ] && [ -n "${WEZDECK_REPO:-}" ]; then
  REPO_ROOT="$WEZDECK_REPO"
fi
PROMPT_FILE="$SCRIPT_DIR/session-search-ask-prompt.md"
PROVIDER_LIB="$REPO_ROOT/skills/adversarial-review/lib/provider.sh"

order="claude"
effort="${WEZDECK_SESSION_ASK_EFFORT:-low}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --order)
      order="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

# Ensure user/fnm/nvm CLI paths are visible under minimal systemd service PATH.
for extra_bin in \
  "$HOME/.local/bin" \
  "$HOME/.local/share/fnm/aliases/default/bin" \
  "$HOME/.fnm/aliases/default/bin" \
  "$HOME/.nvm/current/bin" \
  "$HOME/.grok/bin" \
  "$HOME/.codex/bin"; do
  if [ -d "$extra_bin" ] && [[ ":$PATH:" != *":$extra_bin:"* ]]; then
    PATH="$extra_bin:$PATH"
  fi
done
export PATH

[ -f "$PROMPT_FILE" ] || { echo "missing prompt: $PROMPT_FILE" >&2; exit 2; }
[ -f "$PROVIDER_LIB" ] || { echo "missing provider lib: $PROVIDER_LIB" >&2; exit 2; }

export ADV_MODEL_CLAUDE="${WEZDECK_SESSION_ASK_MODEL_CLAUDE:-claude-haiku-5-5}"

# shellcheck source=/dev/null
. "$PROVIDER_LIB"

input="$(cat)"
[ -n "$input" ] || exit 0

IFS=',' read -r -a candidates <<<"$order"
last_rc=3
for p in "${candidates[@]}"; do
  [ -n "$p" ] || continue
  provider_available "$p" || continue
  if out="$(printf '%s' "$input" | agent_text "$p" "$PROMPT_FILE" "$effort")"; then
    if [ -n "$out" ] && [ "$out" != "__PROVIDER_UNAVAILABLE__" ]; then
      printf 'provider=%s\n' "$p" >&2
      printf '%s\n' "$out"
      exit 0
    fi
  else
    last_rc=$?
  fi
done

exit "$last_rc"
