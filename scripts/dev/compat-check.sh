#!/usr/bin/env bash
# Cross-OS compatibility gate: the same checks run locally and in the
# .github/workflows/compat.yml matrix (ubuntu-latest, macos-latest), so
# "supports macOS" is something a real Mac proved, not something we read off
# the code.
#
#   go       go vet + go test for wezdeck-host on this OS
#   cross    static builds for linux/darwin × amd64/arm64
#   shell    bash -n on every runtime / dev script
#   units    tests/hook-units suites (WEZDECK_COMPAT_UNITS overrides the list)
#   launchd  plutil -lint on the generated LaunchAgents (macOS only)
#
# Usage:
#   scripts/dev/compat-check.sh [SECTION...]   # default: all sections
# Exit status is non-zero when any section fails; a summary prints last.
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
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
  if (cd "$host_dir" && "$go" vet ./... && "$go" test -count=1 ./...); then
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
  if [[ -n "${WEZDECK_COMPAT_UNITS:-}" ]]; then
    list="$WEZDECK_COMPAT_UNITS"
  else
    list="$(cd "$repo_root/tests/hook-units" && ls test_*.sh | sed 's/\.sh$//')"
  fi
  log="$(mktemp -d)"
  echo "== hook units (logs: $log)"
  for name in $list; do
    t="$repo_root/tests/hook-units/$name.sh"
    [[ -f "$t" ]] || { bad+=("$name(missing)"); continue; }
    if bash "$t" >"$log/$name.log" 2>&1; then
      echo "  ok   $name"
    else
      echo "  FAIL $name"
      sed 's/^/       | /' "$log/$name.log" | grep -E 'FAIL|rror|not found|illegal|invalid|usage' | head -8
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
