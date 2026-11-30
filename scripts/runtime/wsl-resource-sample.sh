#!/usr/bin/env bash
# Read-only guest resource probes for the 30-second OOM recorder snapshot.

cpu_stat_path() {
  printf '%s.cpu-stat\n' "$(status_file_path)"
}

read_cpu_stat() {
  local fields=() value total=0
  read -ra fields < /proc/stat 2>/dev/null || true
  [[ "${fields[0]:-}" == cpu ]] || { printf '0 0'; return; }
  for value in "${fields[@]:1:8}"; do
    [[ "$value" =~ ^[0-9]+$ ]] || { printf '0 0'; return; }
    total=$((total + value))
  done
  printf '%s %s' "$total" "$((${fields[4]} + ${fields[5]}))"
}

read_cpu_usage() {
  local total=0 idle=0 old_total=0 old_idle=0 delta_total=0 delta_idle=0 usage=0.0 path
  read -r total idle <<<"$(read_cpu_stat)"
  path="$(cpu_stat_path)"
  if [[ -f "$path" ]]; then
    read -r old_total old_idle < "$path" || true
  fi
  printf '%s %s\n' "$total" "$idle" > "${path}.tmp.$$" 2>/dev/null || true
  mv -f "${path}.tmp.$$" "$path" 2>/dev/null || rm -f "${path}.tmp.$$" 2>/dev/null || true
  if [[ "$old_total" =~ ^[0-9]+$ && "$old_idle" =~ ^[0-9]+$ ]] && (( total > old_total )); then
    delta_total=$((total - old_total))
    delta_idle=$((idle - old_idle))
    usage="$(awk -v busy="$((delta_total - delta_idle))" -v total="$delta_total" 'BEGIN { if (total > 0) printf "%.1f", busy * 100 / total; else print "0.0" }')"
  fi
  printf '%s\n' "$usage"
}

read_psi_avg10() {
  local file="$1" value
  value="$(awk '/^some / { for (i = 1; i <= NF; i++) if ($i ~ /^avg10=/) { sub(/^avg10=/, "", $i); print $i; exit } }' "$file" 2>/dev/null)"
  [[ "$value" =~ ^[0-9]+([.][0-9]+)?$ ]] && printf '%s\n' "$value" || printf '0.0\n'
}

top_processes_json() {
  local sort="$1" metric="$2" first=1 pid value comm
  printf '['
  while read -r pid value comm; do
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    [[ "$value" =~ ^[0-9]+([.][0-9]+)?$ ]] || continue
    comm="${comm//\\/}"
    comm="${comm//\"/}"
    (( first )) || printf ','
    first=0
    printf '{"pid":%s,"%s":%s,"comm":"%s"}' "$pid" "$metric" "$value" "$comm"
  done < <(ps -eo "pid=,$sort=,comm=" --sort="-$sort" 2>/dev/null | head -5)
  printf ']'
}

resource_history_path() {
  printf '%s\n' "${WEZTERM_OOM_HISTORY_FILE:-/var/lib/wezterm-oom-guard/history.ndjson}"
}

append_resource_history() {
  local path tmp
  path="$(resource_history_path)"
  mkdir -p "$(dirname "$path")" 2>/dev/null || return 1
  tmp="${path}.tmp.$$"
  if [[ -f "$path" ]]; then
    tail -n 239 "$path" > "$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  else
    : > "$tmp" 2>/dev/null || return 1
  fi
  printf '{"sampled_at":%s,"loadavg_1":%s,"cpu_used_pct":%s,"psi_cpu_some10":%s,"psi_io_some10":%s,"mem_used_pct":%s,"swap_used_pct":%s,"sample_duration_ms":%s}\n' \
    "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8" >> "$tmp" || { rm -f "$tmp" 2>/dev/null; return 1; }
  chmod 0644 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$path" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
}

publish_status() {
  local started_ms="$(now_ms)"
  local level="$1" mem_total="$2" mem_avail="$3" mem_pct="$4"
  local swap_total="$5" swap_used="$6" swap_pct="$7"
  local path tmp top_comm="" top_rss=""
  local load1=0 load5=0 load15=0 proc_runnable=0 proc_total=0
  local cpu_used_pct=0.0 psi_cpu=0.0 psi_io=0.0 psi_memory=0.0
  local top_cpu top_memory sample_duration_ms sampled_at_ms

  if [[ "$level" != "ok" ]]; then
    read -r top_rss top_comm <<<"$(top_consumer)"
    # A process controls comm; strip characters that could break the JSON.
    top_comm="${top_comm//\\/}"
    top_comm="${top_comm//\"/}"
    [[ "$top_rss" =~ ^[0-9]+$ ]] || top_rss=""
  fi

  read -r load1 load5 load15 proc_runnable proc_total <<<"$(read_loadavg)"
  psi_cpu="$(read_psi_avg10 /proc/pressure/cpu)"
  psi_io="$(read_psi_avg10 /proc/pressure/io)"
  psi_memory="$(read_psi_avg10 /proc/pressure/memory)"

  path="$(status_file_path)"
  mkdir -p "$(dirname "$path")" 2>/dev/null || true
  cpu_used_pct="$(read_cpu_usage)"
  top_cpu="$(top_processes_json pcpu cpu_pct)"
  top_memory="$(top_processes_json pmem memory_pct)"
  sample_duration_ms=$(($(now_ms) - started_ms))
  sampled_at_ms="$(now_ms)"
  tmp="${path}.tmp.$$"
  cat >"$tmp" 2>/dev/null <<EOF
{
  "version": 1,
  "level": "$level",
  "mem_total_mib": $mem_total,
  "mem_avail_mib": $mem_avail,
  "mem_used_pct": $mem_pct,
  "swap_total_mib": $swap_total,
  "swap_used_mib": $swap_used,
  "swap_used_pct": $swap_pct,
  "loadavg_1": $load1,
  "loadavg_5": $load5,
  "loadavg_15": $load15,
  "proc_runnable": $proc_runnable,
  "proc_total": $proc_total,
  "cpu_used_pct": $cpu_used_pct,
  "psi_cpu_some10": $psi_cpu,
  "psi_io_some10": $psi_io,
  "psi_memory_some10": $psi_memory,
  "top_cpu": $top_cpu,
  "top_memory": $top_memory,
  "sample_duration_ms": $sample_duration_ms,
  "top_comm": $( [[ -n "$top_comm" ]] && printf '"%s"' "${top_comm//\"/}" || printf 'null' ),
  "top_rss_mib": ${top_rss:-null},
  "warn_pct": $WARN_PCT,
  "crit_pct": $CRIT_PCT,
  "swap_warn_pct": $SWAP_WARN_PCT,
  "swap_crit_pct": $SWAP_CRIT_PCT,
  "frag_order": $FRAG_ORDER,
  "frag_free_blocks": $(read_frag),
  "frag_min_blocks": $FRAG_MIN_BLOCKS,
  "alloc_failures": $(alloc_fail_count),
  "oom_kill": $(read_oom_kill),
  "heartbeat_at_ms": $sampled_at_ms,
  "updated_at": "$(date --iso-8601=seconds)"
}
EOF
  if mv -f "$tmp" "$path" 2>/dev/null; then
    append_resource_history "$sampled_at_ms" "$load1" "$cpu_used_pct" "$psi_cpu" "$psi_io" "$mem_pct" "$swap_pct" "$sample_duration_ms" || true
  else
    rm -f "$tmp" 2>/dev/null || true
  fi
}
