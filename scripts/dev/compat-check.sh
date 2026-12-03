#!/usr/bin/env bash
# Cross-OS compatibility gate: the same checks run locally and in the
# .github/workflows/compat.yml matrix (ubuntu-latest, macos-latest), so
# "supports macOS" is something a real Mac proved, not something we read off
# the code.
#
#   go       go vet ./... + go test of the portable packages (internal/...) and
#            the OS-sensitive main-package tests in GO_CORE_RUN
#   cross    static builds for linux/darwin × amd64/arm64
#   shell    bash -n on every runtime / dev script
#   units    the core tests/hook-units suites in CORE_UNITS
#            (WEZDECK_COMPAT_UNITS overrides the list, "all" runs every suite)
#   launchd  plutil -lint on the generated LaunchAgents (macOS only)
#
# Scope: core = what a Linux or macOS host needs to run sessions, attention,
# the relay and its installers. Suites that need this dev machine's config
# (agent profiles, tmux ≥ 3.7, lua5.4), WSL / Windows, or browsers stay out:
# they fail on a clean Linux runner too and say nothing about the OS.
#
# Usage:
#   scripts/dev/compat-check.sh [SECTION...]   # default: all sections
# Exit status is non-zero when any section fails; a summary prints last.
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

GO_CORE_RUN='TestWorktreeProcessInUse|TestWaitForWorktreeRelease|TestControlSocket|TestRelayControl|TestWatchLocalDiag|TestDiagSubmit'
CORE_UNITS="
  test_posix_compat test_install_launchd
  test_access_ledger test_agent_run test_agent_session_resolve
  test_agent_attention_adapters test_agent_hooks_retired_status
  test_attention_blank_coords test_attention_health
  test_attention_prompt_watcher_interrupt test_attention_restart_exit_stop
  test_compaction_turn test_lifecycle test_pane_scoped_eviction
  test_session_lifecycle_gate test_user_interact_mru
  test_worktree_context_session_fallback test_tmux_coords_recover
  test_tmux_fix_layout test_tmux_fix_layout_lib test_tmux_fix_layout_behavior
  test_token_rate_report test_runtime_env_retired_names
  test_provider_plugin_discovery test_grok_focus_filter
  test_human_run_source_resolution test_agy_statusline
"
UNIT_TIMEOUT="${WEZDECK_COMPAT_UNIT_TIMEOUT:-300}"

# macOS caps unix socket paths at 104 bytes and its default TMPDIR
# (/var/folders/…) already eats half of that; tests create tmux / relay
# sockets under it.
if [[ "$(uname -s)" == Darwin ]]; then
  export TMPDIR=/tmp
fi
host_dir="$repo_root/native/wezdeck-host"
os="$(uname -s)"
results=()
failed=0

go_bin() {
  command -v go 2>/dev/null && return
  for candidate in "$HOME/.local/go/bin/go" /usr/local/go/bin/go; do
    [[ -x "$candidate" ]] && { printf '%s\n' "$candidate"; return; }
  done
  return 1
}

record() {
  local name="$1" status="$2"
  results+=("$(printf '%-8s %s' "$name" "$status")")
  [[ "$status" == ok* || "$status" == skip* ]] || failed=1
}

section_go() {
  local go
  go="$(go_bin)" || { record go "FAIL (no go toolchain)"; return; }
  echo "== go vet / go test ($os)"
  if (cd "$host_dir" && "$go" vet ./... && "$go" test -count=1 ./internal/... &&
        "$go" test -count=1 -run "$GO_CORE_RUN" .); then
    record go ok
  else
    record go FAIL
  fi
}

section_cross() {
  local go target bad=()
  go="$(go_bin)" || { record cross "FAIL (no go toolchain)"; return; }
  echo "== cross builds"
  for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do
    if (cd "$host_dir" && CGO_ENABLED=0 GOOS="${target%/*}" GOARCH="${target#*/}" \
          "$go" build -o /dev/null .); then
      echo "  ok $target"
    else
      bad+=("$target")
    fi
  done
  (( ${#bad[@]} == 0 )) && record cross ok || record cross "FAIL (${bad[*]})"
}

section_shell() {
  local f n=0 bad=()
  echo "== bash -n"
  while IFS= read -r f; do
    n=$((n + 1))
    bash -n "$f" 2>/dev/null || bad+=("${f#"$repo_root"/}")
  done < <(cd "$repo_root" && git ls-files -z 'scripts/*.sh' 'skills/*.sh' 'tests/*.sh' |
    xargs -0 -n1 printf "$repo_root/%s\n")
  if (( ${#bad[@]} == 0 )); then
    record shell "ok ($n files)"
  else
    printf '  syntax error: %s\n' "${bad[@]}"
    record shell "FAIL (${#bad[@]} files)"
  fi
}

section_units() {
  local t name log bad=() list
  case "${WEZDECK_COMPAT_UNITS:-}" in
    '') list="$CORE_UNITS" ;;
    all) list="$(cd "$repo_root/tests/hook-units" && ls test_*.sh | sed 's/\.sh$//')" ;;
    *) list="$WEZDECK_COMPAT_UNITS" ;;
  esac
  log="$(mktemp -d)"
  echo "== hook units (logs: $log, timeout ${UNIT_TIMEOUT}s each)"
  for name in $list; do
    t="$repo_root/tests/hook-units/$name.sh"
    [[ -f "$t" ]] || { bad+=("$name(missing)"); continue; }
    # perl alarm: macOS has no timeout(1); a hung suite must not eat the job
    if perl -e 'alarm shift; exec @ARGV' "$UNIT_TIMEOUT" bash "$t" >"$log/$name.log" 2>&1; then
      echo "  ok   $name"
    else
      echo "  FAIL $name (exit $?)"
      tail -n 40 "$log/$name.log" | sed 's/^/       | /'
      bad+=("$name")
    fi
  done
  (( ${#bad[@]} == 0 )) && record units ok || record units "FAIL (${#bad[@]}: ${bad[*]})"
}

section_launchd() {
  local svc tmp bad=()
  if [[ "$os" != Darwin ]]; then
    record launchd "skip (plutil is macOS only; plist shape is covered by test_install_launchd)"
    return
  fi
  echo "== plutil -lint"
  tmp="$(mktemp -d)"
  for svc in local otel relay habit; do
    bash "$repo_root/scripts/dev/install-launchd.sh" --print "$svc" >"$tmp/$svc.plist" &&
      plutil -lint "$tmp/$svc.plist" || bad+=("$svc")
  done
  (( ${#bad[@]} == 0 )) && record launchd ok || record launchd "FAIL (${bad[*]})"
}

sections=("$@")
(( ${#sections[@]} )) || sections=(go cross shell units launchd)
for s in "${sections[@]}"; do
  case "$s" in
    go|cross|shell|units|launchd) "section_$s" ;;
    *) echo "unknown section: $s" >&2; exit 2 ;;
  esac
done

echo
echo "== compat-check summary ($os $(uname -m))"
printf '  %s\n' "${results[@]}"
exit "$failed"
