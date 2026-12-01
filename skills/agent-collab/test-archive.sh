#!/usr/bin/env bash
# Offline tests for `wezdeck ticket archive` (lib/archive.py) — isolated temp store.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd -P)"
cli="$here/../../scripts/runtime/cli/wezdeck"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/ticket-archive-test.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

export TICKETS_ROOT="$tmp/tickets"
export WEZTERM_RUNTIME_LOG_ENABLED=1
export WEZTERM_RUNTIME_LOG_FILE="$tmp/runtime.log"
export TICKET_RUNTIME_LOG=1

mkdir -p "$tmp/fake-repo" "$TICKETS_ROOT"
cat >"$TICKETS_ROOT/config.yml" <<EOF
targets:
  wezdeck:
    path: $tmp/fake-repo
    aliases: [wezdeck]
EOF

pass=0; fail=0
check() {
  local name="$1"; shift
  if "$@"; then
    pass=$((pass + 1)); printf '  ✓ %s\n' "$name"
  else
    fail=$((fail + 1)); printf '  ✗ %s\n' "$name"
  fi
}

echo "ticket archive test (offline)"

mk() {
  "$cli" ticket create --to wezdeck --from human --title "$1" --observed o --assumed a "${@:2}" 2>/dev/null | jq -r .id
}
set_updated() {
  local id="$1" ts="$2"
  python3 - "$TICKETS_ROOT/_data/$id/ticket.md" "$ts" <<'PY'
import re, sys
p, ts = sys.argv[1], sys.argv[2]
txt = open(p, encoding="utf-8").read()
txt = re.sub(r"^updated_at: .*$", f"updated_at: {ts}", txt, count=1, flags=re.M)
open(p, "w", encoding="utf-8").write(txt)
PY
}

# 1. Aged closed ticket with origin + workspace dir
t_old="$(mk "old closed" --origin '{"system":"fe1","label":"Flag #7","url":"https://fe1.example.com/flags/7"}')"
"$cli" ticket close --id "$t_old" --doc "docs/flag-7.md" >/dev/null
mkdir -p "$TICKETS_ROOT/workspaces/$t_old"
printf 'charter\n' >"$TICKETS_ROOT/workspaces/$t_old/AGENTS.md"
set_updated "$t_old" "2026-08-01T00:00:00Z"

# 2. Recent closed ticket (must not match default 60d)
t_new="$(mk "recent closed")"
"$cli" ticket close --id "$t_new" --no-doc "recent" >/dev/null

# 3. Aged shipped ticket (only matches with --include-shipped)
t_ship="$(mk "old shipped")"
"$cli" ticket set-status --id "$t_ship" --status shipped --owner initiator >/dev/null
set_updated "$t_ship" "2026-08-01T00:00:00Z"

# 4. Guard: alive worktree blocks archive
t_wt="$(mk "alive wt")"
"$cli" ticket close --id "$t_wt" --no-doc "keep" --keep-worktree >/dev/null
mkdir -p "$tmp/fake-wt"
python3 - "$TICKETS_ROOT/_data/$t_wt/meta.json" "$tmp/fake-wt" <<'PY'
import json, sys
p, wt = sys.argv[1], sys.argv[2]
d = json.load(open(p)); d["worktree"] = wt; json.dump(d, open(p, "w"))
PY
set_updated "$t_wt" "2026-08-01T00:00:00Z"

# 5. Guard: run in flight blocks archive
t_run="$(mk "in flight")"
"$cli" ticket close --id "$t_run" --no-doc "x" >/dev/null
mkdir -p "$TICKETS_ROOT/_data/$t_run/runs"
printf '{}\n' >"$TICKETS_ROOT/_data/$t_run/runs/run-20260801-000000-aaaaaa.launch.json"
set_updated "$t_run" "2026-08-01T00:00:00Z"

# 6. Guard: child of open parent blocks archive
t_parent="$(mk "open parent")"
t_child="$(mk "closed child")"
"$cli" ticket close --id "$t_child" --no-doc "done" >/dev/null
python3 - "$TICKETS_ROOT/_data/$t_child/meta.json" "$t_parent" <<'PY'
import json, sys
p, par = sys.argv[1], sys.argv[2]
d = json.load(open(p)); d["parent"] = par; json.dump(d, open(p, "w"))
PY
set_updated "$t_child" "2026-08-01T00:00:00Z"

# Reject non-terminal status
if "$cli" ticket archive --status submitted >/dev/null 2>&1; then
  fail=$((fail + 1)); printf '  ✗ non-terminal status refused\n'
else
  pass=$((pass + 1)); printf '  ✓ non-terminal status refused\n'
fi

# Dry-run checks
dry="$("$cli" ticket archive --dry-run --min-age 60d)"
check "dry-run plans only aged clean closed ticket and reports skipped guards" \
  bash -c "jq -e --arg old '$t_old' --arg wt '$t_wt' --arg run '$t_run' --arg ch '$t_child' '
    .ok == true and .dry_run == true and .planned == 1 and .skipped == 3
    and ([.candidates[] | select(.action==\"plan\") | .id] == [\$old])
    and ([.candidates[] | select(.id==\$wt)][0].reason == \"worktree_alive\")
    and ([.candidates[] | select(.id==\$run)][0].reason == \"run_in_flight\")
    and ([.candidates[] | select(.id==\$ch)][0].reason == \"parent_open\")
  ' <<<'$dry' >/dev/null"
check "dry-run does not delete _data dir" test -d "$TICKETS_ROOT/_data/$t_old"

# Execute default (closed,rejected,failed; >=60d)
exec_out="$("$cli" ticket archive --execute --min-age 60d)"
check "execute archives aged closed ticket, skips guarded ones, preserves recent + shipped" \
  bash -c "
    jq -e --arg old '$t_old' '.ok == true and .dry_run == false and .archived == 1 and .skipped == 3 and .bytes_reclaimed > 0' <<<'$exec_out' >/dev/null
    test ! -d '$TICKETS_ROOT/_data/$t_old'
    test ! -d '$TICKETS_ROOT/workspaces/$t_old'
    test -d '$TICKETS_ROOT/_data/$t_new'
    test -d '$TICKETS_ROOT/_data/$t_ship'
    test -d '$TICKETS_ROOT/_data/$t_wt'
  "

# Verify tombstone via api show + schema validation
show_old="$("$cli" ticket api show --id "$t_old")"
check "api show returns rich archived tombstone after archive --execute" \
  bash -c "jq -e --arg id '$t_old' '
    .ok == false and .error.code == \"not_found\"
    and .error.archived.id == \$id
    and .error.archived.title == \"old closed\"
    and .error.archived.solution_doc == \"docs/flag-7.md\"
    and .error.archived.status == \"closed\"
    and (.error.archived.closed_at | type == \"string\")
    and (.error.archived.archived_at | type == \"string\")
    and .error.archived.origin.url == \"https://fe1.example.com/flags/7\"
  ' <<<'$show_old' >/dev/null"
check "archived tombstone validates against show.schema.json" \
  python3 "$here/lib/validate_api.py" show <<<"$show_old"
check "reindex removed symlink and index entry for archived ticket" \
  bash -c "jq -e --arg id '$t_old' '.tickets | map(.id) | index(\$id) == null' '$TICKETS_ROOT/index.json' >/dev/null"
check "runtime.log recorded collab archived event" \
  grep -q 'message="collab archived".*ticket="'"$t_old"'"' "$WEZTERM_RUNTIME_LOG_FILE"

# Execute with --include-shipped archives old shipped ticket
ship_out="$("$cli" ticket archive --execute --include-shipped --min-age 60d)"
check "--include-shipped archives aged shipped ticket with tombstone" \
  bash -c "
    jq -e '.ok == true and .archived == 1' <<<'$ship_out' >/dev/null
    test ! -d '$TICKETS_ROOT/_data/$t_ship'
    jq -e '.ok == false and .error.archived.status == \"shipped\" and .error.archived.title == \"old shipped\"' <<<\"\$('$cli' ticket api show --id '$t_ship')\" >/dev/null
  "

# --id defaults min-age to 0 so recent closed ticket can be archived explicitly
one_out="$("$cli" ticket archive --execute --id "$t_new")"
check "--id archives explicit recent closed ticket (default min-age=0)" \
  bash -c "jq -e '.ok == true and .archived == 1' <<<'$one_out' >/dev/null && test ! -d '$TICKETS_ROOT/_data/$t_new'"

echo "---"
printf 'pass=%d fail=%d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
