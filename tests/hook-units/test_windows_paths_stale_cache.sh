#!/usr/bin/env bash
# An expired windows-paths cache must still resolve when there is no interop
# (systemd user units have no cmd.exe on PATH); otherwise the disk-guard timer
# publishes to a guest-local file once a day and the Web console reports
# 资源监测已中断 (2026-12-04).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d /tmp/wezdeck-windows-paths-stale.XXXXXX)"
trap 'rm -rf "$TEST_ROOT"' EXIT
mkdir -p "$TEST_ROOT/bin" "$TEST_ROOT/cache/wezterm-runtime" "$TEST_ROOT/windows"
export HOME="$TEST_ROOT/home"
export XDG_CACHE_HOME="$TEST_ROOT/cache"
export WINDOWS_POWERSHELL_CWD="$TEST_ROOT/windows"
unset WEZTERM_NO_PATH_CACHE WINDOWS_RUNTIME_STATE_WSL WINDOWS_LOCALAPPDATA_WSL \
  WINDOWS_USERPROFILE_WSL WINDOWS_RUNTIME_PATHS_SOURCE
cache="$TEST_ROOT/cache/wezterm-runtime/windows-paths.env"
cat >"$cache" <<'EOF'
WINDOWS_LOCALAPPDATA_WSL=/mnt/c/Users/Cached/AppData/Local
WINDOWS_USERPROFILE_WSL=/mnt/c/Users/Cached
WINDOWS_RUNTIME_STATE_WSL=/mnt/c/Users/Cached/AppData/Local/wezterm-runtime
EOF
touch -d '3 days ago' "$cache"
# No cmd.exe anywhere on PATH: only the test bin plus coreutils.
export PATH="$TEST_ROOT/bin:/usr/bin:/bin"

resolve() {
  (
    # shellcheck disable=SC1091
    source "$ROOT/scripts/runtime/windows-runtime-paths-lib.sh"
    if windows_runtime_detect_paths; then
      printf '%s|%s\n' "$WINDOWS_RUNTIME_STATE_WSL" "${WINDOWS_RUNTIME_PATHS_SOURCE:-}"
    else
      printf 'fail\n'
    fi
  )
}

# 1. expired cache + no interop → cached paths, flagged stale
[[ "$(resolve)" == "/mnt/c/Users/Cached/AppData/Local/wezterm-runtime|stale-cache" ]]
# the stale fallback must not touch the mtime (next interop caller refreshes)
(( $(date +%s) - $(stat -c %Y "$cache") > 86400 ))

# 2. no cache + no interop → still fails (caller picks its own fallback)
mv "$cache" "$cache.bak"
[[ "$(resolve)" == fail ]]
mv "$cache.bak" "$cache"

# 3. WEZTERM_NO_PATH_CACHE bypasses the stale fallback too
[[ "$(WEZTERM_NO_PATH_CACHE=1 resolve)" == fail ]]

# 4. interop present → fresh detection wins and rewrites the cache
printf '#!/usr/bin/env bash\ncase "$*" in *LOCALAPPDATA*) printf "C:\\\\Users\\\\Live\\\\AppData\\\\Local\\r\\n";; *) printf "C:\\\\Users\\\\Live\\r\\n";; esac\n' >"$TEST_ROOT/bin/cmd.exe"
printf '#!/usr/bin/env bash\ncase "$2" in *Local) printf "/mnt/c/Users/Live/AppData/Local\\n";; *) printf "/mnt/c/Users/Live\\n";; esac\n' >"$TEST_ROOT/bin/wslpath"
chmod +x "$TEST_ROOT/bin/cmd.exe" "$TEST_ROOT/bin/wslpath"
[[ "$(resolve)" == "/mnt/c/Users/Live/AppData/Local/wezterm-runtime|" ]]
(( $(date +%s) - $(stat -c %Y "$cache") < 60 ))

printf 'PASS windows-paths-stale-cache\n'
