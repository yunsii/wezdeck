#!/usr/bin/env bash
# Static checks for the Go module (native/wezdeck-host).
#
#   gofmt -l       formatting drift
#   go vet         compiler-adjacent mistakes
#   staticcheck    go.mod `tool` (staticcheck.conf next to go.mod)
#   govulncheck    with --vuln: known vulnerabilities reachable from our code,
#                  in dependencies and in the Go toolchain go.mod pins
#
# The tools are pinned in go.mod (`go get -tool …`), so every machine runs the
# same version under the same toolchain. Pre-commit runs the first three when
# a file under native/wezdeck-host/ is staged and adds --vuln when go.mod or
# go.sum is; `skills/repo-hygiene/run.sh audit` runs all four.
#
# Exit 1 when any check fails.
set -euo pipefail

vuln=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --vuln) vuln=1; shift ;;
    -h|--help)
      printf 'Usage: %s [--vuln]\n' "$(basename "$0")"
      exit 0
      ;;
    *)
      printf 'unknown argument: %s\n' "$1" >&2
      exit 2
      ;;
  esac
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
module="$repo_root/native/wezdeck-host"
cd "$module"

if ! command -v go >/dev/null 2>&1; then
  printf '[check-go] go not found on PATH — skip\n' >&2
  exit 0
fi

fail=0
note() { printf '[check-go] %s\n' "$*"; }

unformatted="$(gofmt -l .)"
if [[ -n "$unformatted" ]]; then
  note "FAIL gofmt: run 'gofmt -w' on:"
  printf '  %s\n' $unformatted
  fail=1
fi

if ! go vet ./...; then
  note "FAIL go vet"
  fail=1
fi

if ! go tool staticcheck ./...; then
  note "FAIL staticcheck"
  fail=1
fi

if (( vuln )); then
  if ! go tool govulncheck ./...; then
    note "FAIL govulncheck: upgrade the module or the go.mod toolchain line"
    fail=1
  fi
fi

if (( fail )); then
  exit 1
fi
note "ok$( (( vuln )) && printf ' (with govulncheck)')"
