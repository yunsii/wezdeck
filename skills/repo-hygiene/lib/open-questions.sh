# shellcheck shell=bash
# docs/diagnostics.md open questions: fixed `- **#N**` ids, no struck-through
# (closed) entries, a `Review by:` date on each (lib/open-questions.py).

HYGIENE_OPENQ_FAILS=0

# Args: root, mode (pre-commit|audit), optional staged paths...
# pre-commit: only when docs/diagnostics.md is staged; a passed review date is
#             printed, never blocking (an unrelated edit must not be held up).
# audit: always.
hygiene_check_open_questions() {
  local root="$1"
  local mode="$2"
  shift 2
  HYGIENE_OPENQ_FAILS=0
  local doc="docs/diagnostics.md" f need=0
  case "$mode" in
    pre-commit)
      for f in "$@"; do
        [[ "$f" == "$doc" ]] && need=1 && break
      done
      (( need )) || return 0
      ;;
    audit) ;;
    *)
      hygiene_err "open-questions: unknown mode $mode"
      HYGIENE_OPENQ_FAILS=1
      return 1
      ;;
  esac
  [[ -f "$root/$doc" ]] || return 0
  local out rc
  set +e
  out="$(python3 "$HYGIENE_HOME/lib/open-questions.py" "$root" 2>&1)"
  rc=$?
  set -e
  [[ -n "$out" ]] && printf '%s\n' "$out"
  if (( rc != 0 )); then
    HYGIENE_OPENQ_FAILS=1
    return 1
  fi
  return 0
}
