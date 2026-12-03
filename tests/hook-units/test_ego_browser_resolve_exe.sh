#!/usr/bin/env bash
# ego_browser_resolve_exe against faked ego install layouts (no Windows needed).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/runtime/ego-browser-lib.sh"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf '  ok  %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  FAIL %s\n' "$1"; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# Stub wslpath: C:\X\Y -> $tmp/c/X/Y
mkdir -p "$tmp/bin"
cat >"$tmp/bin/wslpath" <<STUB
#!/usr/bin/env bash
[[ "\$1" == "-u" ]] && shift
p="\${1//\\\\//}"
printf '%s\n' "$tmp/c/\${p#[A-Za-z]:/}"
STUB
chmod +x "$tmp/bin/wslpath"
export PATH="$tmp/bin:$PATH"
unset EGO_BROWSER_EXE
export EGO_BROWSER_DEFAULT_APP_ROOT="$tmp/no-default-app-root"

# Fresh fake profile + Application root per case.
setup_case() {
  rm -rf "$tmp/c" "$tmp/profile"
  APP="$tmp/c/Program Files/Citro Labs/ego lite/Application"
  STATE="$tmp/profile/.local/share/ego"
  mkdir -p "$APP" "$STATE"
  export WINDOWS_USERPROFILE_WSL="$tmp/profile"
}
mkver() { mkdir -p "$APP/$1"; [[ "${2:-exe}" == exe ]] && : >"$APP/$1/ego-browser.exe"; return 0; }

expect() {
  local label="$1" want="$2" got
  got="$(ego_browser_resolve_exe 2>/dev/null || true)"
  if [[ "$got" == "$want" ]]; then ok "$label"; else bad "$label (got '$got', want '$want')"; fi
}

printf '▸ ego_browser_resolve_exe\n'

# 1. Steady state: Current -> version dir with the exe.
setup_case
mkver 0.6.4.28
ln -s "$APP/0.6.4.28" "$APP/Current"
ln -s "$APP/Current" "$STATE/active_version_dir"
expect 'active_version_dir resolves to real path' "$APP/0.6.4.28/ego-browser.exe"

# 2. Upgrade window: Current is a real dir w/o exe; lite_running_version (CRLF, Windows path).
setup_case
mkver 0.6.4.28
mkdir -p "$APP/Current/Extensions"; : >"$APP/Current/0.6.4.28.manifest"
ln -s "$APP/Current" "$STATE/active_version_dir"
printf 'C:\\Program Files\\Citro Labs\\ego lite\\Application\\0.6.4.28\r\n' >"$STATE/lite_running_version"
expect 'lite_running_version (CRLF) when Current lacks exe' "$APP/0.6.4.28/ego-browser.exe"

# 2b. Same, no trailing newline.
printf 'C:\\Program Files\\Citro Labs\\ego lite\\Application\\0.6.4.28' >"$STATE/lite_running_version"
expect 'lite_running_version without trailing newline' "$APP/0.6.4.28/ego-browser.exe"

# 3. No lite_running_version: newest versioned dir that has the exe wins.
setup_case
mkver 0.6.2.7
mkver 0.6.10.1
mkver 0.6.11.0 noexe
mkdir -p "$APP/Current"
ln -s "$APP/Current" "$STATE/active_version_dir"
expect 'scan Application/ via active_version_dir parent (sort -V, skip exe-less)' "$APP/0.6.10.1/ego-browser.exe"

# 3b. lite_running_version points at a dir without exe: scan its parent.
rm "$STATE/active_version_dir"
printf 'C:\\Program Files\\Citro Labs\\ego lite\\Application\\0.6.11.0\n' >"$STATE/lite_running_version"
expect 'scan Application/ via lite_running_version parent' "$APP/0.6.10.1/ego-browser.exe"

# 3c. Default app root fallback when profile has no pointers.
setup_case
mkver 0.7.0.1
EGO_BROWSER_DEFAULT_APP_ROOT="$APP" expect 'default Application root fallback' "$APP/0.7.0.1/ego-browser.exe"

# 4. Nothing found -> error.
setup_case
if ego_browser_resolve_exe >/dev/null 2>&1; then bad 'not found fails'; else ok 'not found fails'; fi

# 5. EGO_BROWSER_EXE override semantics unchanged.
setup_case
mkver 0.6.4.28
ln -s "$APP/0.6.4.28" "$STATE/active_version_dir"
if EGO_BROWSER_EXE="$tmp/missing.exe" ego_browser_resolve_exe >/dev/null 2>&1; then
  bad 'EGO_BROWSER_EXE missing file still fails'
else
  ok 'EGO_BROWSER_EXE missing file still fails'
fi
: >"$tmp/custom.exe"
got="$(EGO_BROWSER_EXE="$tmp/custom.exe" ego_browser_resolve_exe)"
[[ "$got" == "$tmp/custom.exe" ]] && ok 'EGO_BROWSER_EXE wins' || bad "EGO_BROWSER_EXE wins (got $got)"

printf 'ego_browser_resolve_exe: %d passed, %d failed\n' "$pass" "$fail"
((fail == 0))
