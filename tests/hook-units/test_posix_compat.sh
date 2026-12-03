#!/usr/bin/env bash
# Unit tests for scripts/runtime/compat/ (flock / setsid / sha1sum shims for
# hosts without util-linux). The shims are called by path, so this runs on
# Linux too, where the real tools would otherwise win on PATH.
set -u

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
compat="$repo_root/scripts/runtime/compat"
FLOCK="$compat/flock"
SETSID="$compat/setsid"

pass=0
fail=0
check() {
  local name="$1"; shift
  if "$@"; then
    pass=$((pass + 1)); printf '  PASS  %s\n' "$name"
  else
    fail=$((fail + 1)); printf '  FAIL  %s\n' "$name"
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
lock="$tmp/x.lock"

# Holder takes the lock on fd 9 and keeps it after the shim exits.
( exec 9>"$lock"; "$FLOCK" -x 9 || exit 3; touch "$tmp/held"; sleep 1.2; touch "$tmp/released" ) &
holder=$!
for _ in $(seq 50); do [[ -e "$tmp/held" ]] && break; sleep 0.05; done

check "fd lock persists after shim exits (-n fails)" \
  bash -c "exec 9>'$lock'; ! '$FLOCK' -n 9"
start=$(date +%s)
check "-w times out with exit 1" bash -c "exec 9>'$lock'; '$FLOCK' -w 0.3 9; [[ \$? == 1 ]]"
check "-w gives up within the timeout" bash -c "(( \$(date +%s) - $start <= 2 ))"
check "blocking -x waits for the holder" bash -c "exec 9>'$lock'; '$FLOCK' -x 9 && [[ -e '$tmp/released' ]]"
wait "$holder"

check "-n succeeds once free" bash -c "exec 9>'$lock'; '$FLOCK' -n 9"
check "-u releases inside the same shell" \
  bash -c "exec 9>'$lock'; '$FLOCK' -x 9 && '$FLOCK' -u 9 && bash -c \"exec 8>'$lock'; '$FLOCK' -n 8\""
check "read-only fd works" bash -c "exec 9<'$lock'; '$FLOCK' -s 9"

check "command form runs and returns its status" bash -c "'$FLOCK' -x '$lock' sh -c 'exit 7'; [[ \$? == 7 ]]"
check "command form holds the lock while running" \
  bash -c "'$FLOCK' -x '$lock' bash -c \"exec 8>'$lock'; ! '$FLOCK' -n 8\""
check "-o still locks around the command" \
  bash -c "'$FLOCK' -x -o '$lock' bash -c \"exec 8>'$lock'; ! '$FLOCK' -n 8\""
check "unknown option is rejected" bash -c "! '$FLOCK' -Z 9 2>/dev/null"

# a new session also makes the child its own process-group leader (pgid ==
# pid); ps -o pgid works on Linux and macOS, sid does not exist on macOS
leader="$("$SETSID" sh -c 'echo "$$ $(ps -o pgid= -p $$)"' | tr -s ' ')"
check "setsid makes the child a session / group leader" test "${leader% *}" = "${leader#* }"
check "setsid passes argv through" bash -c "[[ \"\$('$SETSID' printf '%s|' a 'b c')\" == 'a|b c|' ]]"

want="$(printf abc | shasum -a 1)"
check "sha1sum shim matches shasum" bash -c "[[ \"\$(printf abc | '$compat/sha1sum')\" == '$want' ]]"

want="$(printf abc | shasum -a 256)"
check "sha256sum shim matches shasum" bash -c "[[ \"\$(printf abc | '$compat/sha256sum')\" == '$want' ]]"

forced="$(WEZDECK_COMPAT_FORCE_DATE=1 bash -c ". '$repo_root/scripts/runtime/posix-compat-lib.sh'; date +%s%3N; date +%s%N; date -u +%Y")"
ms="$(sed -n 1p <<<"$forced")"; ns="$(sed -n 2p <<<"$forced")"
now_s="$(command date +%s)"
check "date %3N fallback gives 13-digit ms" bash -c "[[ '$ms' =~ ^[0-9]{13}\$ ]] && (( ${ms:0:10} - $now_s <= 2 && $now_s - ${ms:0:10} <= 2 ))"
check "date %N fallback gives 19-digit ns" bash -c "[[ '$ns' =~ ^[0-9]{19}\$ ]]"
real_ms="$(bash -c ". '$repo_root/scripts/runtime/posix-compat-lib.sh'; date +%s%3N")"
printf '    (host date via compat lib: %s)\n' "$real_ms"
check "date %3N on this host is 13-digit ms" bash -c "[[ '$real_ms' =~ ^[0-9]{13}\$ ]]"
# process helpers: real /proc on Linux, forced ps path via a missing root
sleep 30 &
kid=$!
for root in /proc "$tmp/no-proc"; do
  [[ "$root" == /proc && ! -d /proc/self ]] && continue
  label="$( [[ $root == /proc ]] && echo proc || echo ps )"
  check "proc_cmdline ($label)" bash -c "[[ \"\$(WEZDECK_PROC_ROOT='$root'; . '$repo_root/scripts/runtime/posix-compat-lib.sh'; proc_cmdline $kid)\" == 'sleep 30'* ]]"
  check "proc_children ($label)" bash -c "[[ \" \$(WEZDECK_PROC_ROOT='$root'; . '$repo_root/scripts/runtime/posix-compat-lib.sh'; proc_children $$) \" == *' $kid '* ]]"
  check "new_uuid ($label)" bash -c "[[ \"\$(WEZDECK_PROC_ROOT='$root'; . '$repo_root/scripts/runtime/posix-compat-lib.sh'; new_uuid)\" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\$ ]]"
done
kill "$kid" 2>/dev/null; wait "$kid" 2>/dev/null
touch -t 202001020304 "$tmp/old.jsonl"
touch "$tmp/new.jsonl"
check "file_stat %Y" bash -c ". '$repo_root/scripts/runtime/posix-compat-lib.sh'; [[ \"\$(file_stat %Y '$tmp/old.jsonl')\" == \"\$(perl -e 'print +(stat shift)[9]' '$tmp/old.jsonl')\" ]]"
check "file_stat %s" bash -c ". '$repo_root/scripts/runtime/posix-compat-lib.sh'; printf abc >'$tmp/three'; [[ \"\$(file_stat %s '$tmp/three')\" == 3 ]]"
check "find_by_mtime lists newest first after sort" bash -c ". '$repo_root/scripts/runtime/posix-compat-lib.sh'; [[ \"\$(find_by_mtime '$tmp' '*.jsonl' | sort -nr | head -1 | cut -d' ' -f2-)\" == '$tmp/new.jsonl' ]]"
check "date without %N passes through" test "$(sed -n 3p <<<"$forced")" = "$(command date -u +%Y)"

before="$PATH"
# shellcheck source=/dev/null
. "$repo_root/scripts/runtime/posix-compat-lib.sh"
. "$repo_root/scripts/runtime/posix-compat-lib.sh"
check "compat dir appended once, at the end" \
  bash -c "[[ '$PATH' == '$before:$compat' ]]"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
(( fail == 0 ))
