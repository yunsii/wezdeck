#!/usr/bin/env bash

failed_cdp_files_from_log() {
  local log="$1"
  sed -E 's/\x1B\[[0-9;]*[[:alpha:]]//g' "$log" |
    sed -n 's/^ *FAIL  *\(tests\/[^ ]*\.cdp\.test\.ts\).*/\1/p' |
    sort -u
}
