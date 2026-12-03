#!/usr/bin/env bash
# Read-only checks and explicit installation for user-level agent hooks.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../.." && pwd -P)"
template_dir="$repo_root/scripts/runtime/agent-attention/install"
hooks_home="${AGENT_HOOKS_HOME:-${HOME:-}}"
provider=all
quiet=0

usage() {
  cat <<'EOF'
usage:
  scripts/dev/agent-hooks.sh check [--provider all|claude|codex|grok|agy] [--quiet]
  scripts/dev/agent-hooks.sh install --provider claude|codex|grok|agy|all
  scripts/dev/agent-hooks.sh probe

AGENT_HOOKS_HOME overrides the home directory used for user hook settings.
EOF
}

die() { printf 'agent-hooks: %s\n' "$*" >&2; exit 2; }
require_jq() { command -v jq >/dev/null 2>&1 || die 'jq is required'; }

provider_file() {
  case "$1" in
    claude) printf '%s/.claude/settings.json\n' "$hooks_home" ;;
    codex) printf '%s/.codex/hooks.json\n' "$hooks_home" ;;
    # Grok loads every ~/.grok/hooks/*.json; keep WezDeck attention in one file.
    grok) printf '%s/.grok/hooks/wezdeck-attention.json\n' "$hooks_home" ;;
    *) return 1 ;;
  esac
}

provider_template() {
  case "$1" in
    claude) printf '%s/claude-hooks.json\n' "$template_dir" ;;
    codex) printf '%s/codex-hooks.json\n' "$template_dir" ;;
    grok) printf '%s/grok-hooks.json\n' "$template_dir" ;;
    *) return 1 ;;
  esac
}

load_requirements() {
  extra_hooks=()
  case "$1" in
    claude)
      # PreCompact / SessionStart compact: context compaction for the
      # phone's progress line (agent-attention/turn-lib.sh)
      # SessionStart resume: /resume switched the pane to another
      # conversation — handled like clear, so the phone follows it
      events=(UserPromptSubmit Notification Stop PreToolUse PostToolUse SessionStart
        PreCompact SessionStart:compact SessionStart:resume)
      actions=(running waiting done resolved resolved pane-evict compacting compacted pane-evict)
      adapter_fragment='scripts/claude-hooks/emit-agent-status.sh'
      adapter_path="$repo_root/scripts/claude-hooks/emit-agent-status.sh"
      session_start_matcher=clear
      # hooks of their own script: event=command (the reply's streaming
      # lines for the web console, claude_stream.go)
      extra_hooks=("MessageDisplay=$repo_root/scripts/claude-hooks/message-stream.sh")
      ;;
    codex)
      events=(UserPromptSubmit PermissionRequest Stop PreToolUse PostToolUse SessionStart)
      actions=(running waiting done resolved resolved pane-evict)
      adapter_fragment='scripts/runtime/agent-attention/adapters/codex.sh'
      adapter_path="$repo_root/scripts/runtime/agent-attention/adapters/codex.sh"
      session_start_matcher=clear
      ;;
    grok)
      # SessionStart load: /resume / --resume / --continue reopen a saved
      # session (Grok's start source is "load"; Claude's "resume" never
      # matches — see Grok hooks guide). Same pane-evict as new so the
      # web console follows.
      events=(UserPromptSubmit Notification Stop PreToolUse PostToolUse SessionStart
        SessionStart:load)
      actions=(running waiting done resolved resolved pane-evict pane-evict)
      adapter_fragment='scripts/runtime/agent-attention/adapters/grok.sh'
      adapter_path="$repo_root/scripts/runtime/agent-attention/adapters/grok.sh"
      # Grok SessionStart matcher: new covers /new and /clear (Claude's
      # "clear" never matches — see Grok hooks guide).
      session_start_matcher=new
      ;;
    *) return 1 ;;
  esac
}

expected_adapter_command() { printf '%s %s' "$adapter_path" "$2"; }
retired_refresh_command() {
  printf 'bash %s --force --refresh-client >/dev/null 2>&1 &' \
    "$repo_root/scripts/runtime/tmux-status-refresh.sh"
}

json_has_command() {
  local file="$1" event="$2" command="$3"
  jq -e --arg event "$event" --arg command "$command" '
    [ .hooks[$event][]?.hooks[]?
      | select(.type? == "command") | .command ]
    | any(. == $command)
  ' "$file" >/dev/null 2>&1
}

json_has_session_start_command() {
  local file="$1" command="$2" matcher="${3:-clear}"
  jq -e --arg command "$command" --arg matcher "$matcher" '
    [ .hooks.SessionStart[]? | select(.matcher? == $matcher)
      | .hooks[]? | select(.type? == "command") | .command ]
    | any(. == $command)
  ' "$file" >/dev/null 2>&1
}

# Back-compat alias for older call sites / docs that name Claude's matcher.
json_has_clear_command() {
  json_has_session_start_command "$1" "$2" clear
}

# Is there a hook of ours for this event (and SessionStart matcher) at all?
# stale = ours but at another path (repo moved); missing = none — e.g. an
# event added after the last install (Claude PreCompact).
json_event_has_fragment() {
  local file="$1" event="$2" matcher="$3" fragment="$4"
  jq -r --arg event "$event" --arg matcher "$matcher" '
    .hooks[$event][]? | select($matcher == "" or .matcher? == $matcher)
    | .hooks[]? | select(.type? == "command") | .command' "$file" 2>/dev/null \
    | grep -Fq "$fragment"
}

config_is_inline_codex() {
  local file="$hooks_home/.codex/config.toml"
  [[ ! -f "$(provider_file codex)" && -f "$file" ]] || return 1
  grep -Eq '^[[:space:]]*\[\[?hooks|^[[:space:]]*hooks\.' "$file"
}

check_provider() {
  local name="$1" file status=healthy event action expected
  local missing=() stale=()
  load_requirements "$name"
  file="$(provider_file "$name")"

  if [[ ! -f "$file" ]]; then
    if [[ "$name" == codex ]] && config_is_inline_codex; then status=inline-config; else status=missing; fi
    printf 'agent-hooks provider=%s status=%s file=%s\n' "$name" "$status" "$file"
    return 1
  fi
  if ! jq -e 'type == "object" and ((.hooks // {}) | type == "object")' "$file" >/dev/null 2>&1; then
    printf 'agent-hooks provider=%s status=invalid-config file=%s\n' "$name" "$file"
    return 1
  fi

  for i in "${!events[@]}"; do
    event="${events[$i]}"; action="${actions[$i]}"
    expected="$(expected_adapter_command "$name" "$action")"
    # SessionStart[:matcher]: a bare SessionStart uses the provider's
    # default matcher (clear / new)
    if [[ "$event" == SessionStart || "$event" == SessionStart:* ]]; then
      local matcher="${session_start_matcher:-clear}"
      [[ "$event" == SessionStart:* ]] && matcher="${event#SessionStart:}"
      json_has_session_start_command "$file" "$expected" "$matcher" || {
        if json_event_has_fragment "$file" SessionStart "$matcher" "$adapter_fragment"; then stale+=("$event"); else missing+=("$event"); fi
      }
    elif ! json_has_command "$file" "$event" "$expected"; then
      if json_event_has_fragment "$file" "$event" "" "$adapter_fragment"; then stale+=("$event"); else missing+=("$event"); fi
    fi
  done

  local extra
  for extra in "${extra_hooks[@]}"; do
    event="${extra%%=*}"; expected="${extra#*=}"
    json_has_command "$file" "$event" "$expected" || {
      if json_event_has_fragment "$file" "$event" "" "${expected#"$repo_root"/}"; then stale+=("$event"); else missing+=("$event"); fi
    }
  done

  expected="$(retired_refresh_command)"
  for event in Stop PostToolUse; do
    json_has_command "$file" "$event" "$expected" && stale+=("$event:retired-status")
  done
  if (( ${#stale[@]} > 0 )); then status=stale-path; fi
  if (( ${#missing[@]} > 0 )); then status=partial; fi
  if [[ ! -x "$adapter_path" ]]; then status=source-missing; fi

  if [[ "$status" != healthy || "$quiet" != 1 ]]; then
    printf 'agent-hooks provider=%s status=%s file=%s' "$name" "$status" "$file"
    (( ${#missing[@]} > 0 )) && printf ' missing=%s' "$(IFS=,; printf '%s' "${missing[*]}")"
    (( ${#stale[@]} > 0 )) && printf ' stale=%s' "$(IFS=,; printf '%s' "${stale[*]}")"
    printf '\n'
  fi
  [[ "$status" == healthy ]]
}

merge_config() {
  local source="$1" template="$2" output="$3"
  jq -s --arg repo "$repo_root" --arg retired "$(retired_refresh_command)" '
    def render: walk(if type == "string" then gsub("__WEZDECK_REPO__"; $repo) else . end);
    (.[0] // {}) as $user | (.[1] | render | .hooks) as $addition
    | if (($user | type) != "object" or (($user.hooks // {}) | type) != "object") then
        error("user config must contain an object-valued hooks field")
      else reduce ($addition | to_entries[]) as $entry
        ($user | .hooks = ((.hooks // {}) | with_entries(.value |= [ .[] | .hooks |= map(select(.command? != $retired)) | select((.hooks | length) > 0) ]));
          .hooks[$entry.key] =
          reduce ($entry.value[]) as $item ((.hooks[$entry.key] // []);
            if any(.[]; . == $item) then . else . + [$item] end))
      end
  ' "$source" "$template" >"$output"
}

install_provider() {
  local name="$1" target template source output backup
  load_requirements "$name"
  target="$(provider_file "$name")"
  template="$(provider_template "$name")"
  [[ -f "$template" ]] || die "missing template: $template"
  if [[ "$name" == codex ]] && config_is_inline_codex; then
    printf 'agent-hooks provider=%s status=inline-config action=manual-merge\n' "$name" >&2
    return 1
  fi
  mkdir -p "$(dirname "$target")"
  source="$(mktemp)"
  output="$(mktemp)"
  if [[ -f "$target" ]]; then
    cp "$target" "$source"
  else
    printf '{"hooks":{}}\n' >"$source"
  fi
  if ! jq -e 'type == "object" and ((.hooks // {}) | type == "object")' "$source" >/dev/null 2>&1; then
    printf 'agent-hooks provider=%s status=invalid-config file=%s\n' "$name" "$target" >&2
    rm -f "$source" "$output"
    return 1
  fi
  if ! merge_config "$source" "$template" "$output"; then
    printf 'agent-hooks provider=%s status=invalid-config file=%s\n' "$name" "$target" >&2
    rm -f "$source" "$output"
    return 1
  fi
  if [[ -f "$target" ]] && cmp -s "$source" "$output"; then
    printf 'agent-hooks provider=%s status=unchanged file=%s\n' "$name" "$target"
    rm -f "$source" "$output"
    return 0
  fi
  if [[ -f "$target" ]]; then
    backup="$target.bak.$(date '+%Y%m%dT%H%M%S').$$"
    cp -p "$target" "$backup"
    printf 'agent-hooks provider=%s backup=%s\n' "$name" "$backup"
  fi
  chmod 600 "$output"
  mv "$output" "$target"
  rm -f "$source"
  printf 'agent-hooks provider=%s status=installed file=%s\n' "$name" "$target"
}

agy_hooks_file() { printf '%s/.gemini/config/hooks.json\n' "$hooks_home"; }

check_agy() {
  local file expected action event status=healthy
  file="$(agy_hooks_file)"
  expected="$repo_root/scripts/runtime/agent-attention/adapters/agy.sh"
  if [[ ! -f "$file" ]]; then
    printf 'agent-hooks provider=agy status=missing file=%s\n' "$file"
    return 1
  fi
  for pair in 'SessionStart:pane-evict' 'PreInvocation:running' 'PreToolUse:ask-waiting' 'PostToolUse:ask-resolved' 'PostToolUse:resolved' 'Stop:done'; do
    event="${pair%%:*}"; action="${pair#*:}"
    if ! jq -e --arg event "$event" --arg command "$expected $action" '
      [ .["wezdeck-attention"][$event][]?
        | if .hooks then .hooks[] else . end
        | select(.type? == "command") | .command ] | any(. == $command)
    ' "$file" >/dev/null 2>&1; then
      status=partial
    fi
  done
  [[ -x "$expected" ]] || status=source-missing
  if [[ "$status" != healthy || "$quiet" != 1 ]]; then
    printf 'agent-hooks provider=agy status=%s file=%s\n' "$status" "$file"
  fi
  [[ "$status" == healthy ]]
}

install_agy() {
  local target template source output backup
  target="$(agy_hooks_file)"
  template="$template_dir/agy-hooks.json"
  mkdir -p "$(dirname "$target")"
  source="$(mktemp)"
  output="$(mktemp)"
  if [[ -f "$target" ]]; then
    cp "$target" "$source"
  else
    printf '{}\n' >"$source"
  fi
  if ! jq -e 'type == "object"' "$source" >/dev/null 2>&1; then
    printf 'agent-hooks provider=agy status=invalid-config file=%s\n' "$target" >&2
    rm -f "$source" "$output"
    return 1
  fi
  if ! jq -s --arg repo "$repo_root" '
    (.[1] | walk(if type == "string" then gsub("__WEZDECK_REPO__"; $repo) else . end)) as $addition
    | .[0] + $addition
  ' "$source" "$template" >"$output"; then
    rm -f "$source" "$output"
    return 1
  fi
  if [[ -f "$target" ]] && cmp -s "$source" "$output"; then
    printf 'agent-hooks provider=agy status=unchanged file=%s\n' "$target"
    rm -f "$source" "$output"
    return 0
  fi
  if [[ -f "$target" ]]; then
    backup="$target.bak.$(date '+%Y%m%dT%H%M%S').$$"
    cp -p "$target" "$backup"
    printf 'agent-hooks provider=agy backup=%s\n' "$backup"
  fi
  chmod 600 "$output"
  mv "$output" "$target"
  rm -f "$source"
  printf 'agent-hooks provider=agy status=installed file=%s\n' "$target"
}

check_all() {
  local rc=0 name
  for name in claude codex grok; do
    check_provider "$name" || rc=1
  done
  if command -v agy >/dev/null 2>&1; then
    check_agy || rc=1
  fi
  return "$rc"
}

action="${1:-check}"
if [[ $# -gt 0 ]]; then shift; fi
while [[ $# -gt 0 ]]; do
  case "$1" in
    --provider)
      [[ $# -ge 2 ]] || die 'missing value for --provider'
      provider="$2"
      shift 2
      ;;
    --provider=*) provider="${1#*=}"; shift ;;
    --quiet) quiet=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

case "$action" in
  check)
    require_jq
    case "$provider" in
      all) check_all ;;
      claude|codex|grok) check_provider "$provider" ;;
      agy) check_agy ;;
      *) die "unsupported provider: $provider" ;;
    esac
    ;;
  install)
    require_jq
    case "$provider" in
      all)
        install_provider claude; install_provider codex; install_provider grok
        if command -v agy >/dev/null 2>&1; then install_agy; fi
        ;;
      claude|codex|grok) install_provider "$provider" ;;
      agy) install_agy ;;
      *) die "unsupported provider: $provider" ;;
    esac
    ;;
  probe)
    test_script="$repo_root/tests/hook-units/test_agent_attention_adapters.sh"
    [[ -f "$test_script" ]] || die "missing adapter probe: $test_script"
    bash "$test_script"
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
