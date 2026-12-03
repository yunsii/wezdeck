#!/usr/bin/env bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
source "$repo/scripts/dev/session-lifecycle-gate-lib.sh"

for path in \
  native/wezdeck-host/session_new.go \
  native/wezdeck-host/remote_session.go \
  native/wezdeck-host/remote_pane.go \
  web/src/features/session-new.tsx \
  web/src/features/session-delete.tsx \
  web/src/features/console-sessions.tsx \
  scripts/runtime/agent-launcher.sh; do
  printf '%s\n' "$path" | lifecycle_paths_changed || {
    printf 'lifecycle owner did not trigger gate: %s\n' "$path" >&2; exit 1;
  }
done
for path in docs/workspaces.md web/src/features/me-host.tsx native/wezdeck-host/internal/habit/scheduled_tasks.go; do
  if printf '%s\n' "$path" | lifecycle_paths_changed; then
    printf 'unrelated path triggered lifecycle gate: %s\n' "$path" >&2; exit 1
  fi
done
printf 'PASS session-lifecycle-gate\n'
