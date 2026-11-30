#!/usr/bin/env bash
# Read changed paths on stdin; only lifecycle owners require the quick gate.
lifecycle_paths_changed() {
  local path found=0
  while IFS= read -r path; do
    case "$path" in
      native/wezdeck-host/session_*.go | native/wezdeck-host/remote_session*.go | native/wezdeck-host/remote_pane.go | native/wezdeck-host/remote_writes.go | \
      web/src/features/session-*.ts | web/src/features/session-*.tsx | web/src/features/console-sessions.tsx | \
      scripts/runtime/agent-launcher.sh | scripts/runtime/agent-resume.sh | scripts/runtime/session-restart.sh | \
      scripts/runtime/tmux-reset/*.sh | scripts/runtime/tmux-session-persist.sh)
        found=1 ;;
    esac
  done
  ((found))
}
