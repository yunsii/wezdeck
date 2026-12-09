# shellcheck shell=bash
# Repo files must not cite a versioned user-level profile path
# (agent-profiles/v1/...) or a v1 rule id ([vcs-34]): when the active version
# changes, those references silently point at rules that are no longer
# loaded. Cite the rule's owner (project AGENTS.md, a skill, a doc) or
# agent-profiles/current/. See agent-profiles/README.md.

HYGIENE_PROFILE_REF_RE='agent-profiles/v[0-9]+(/|\b)|\[(automation|dependency-triage|documentation|implementation|permissions|permissions-claude|platform-actions|preferences|refactor|repo-bootstrap|reporting|secrets|tool-use|validation|vcs)-[0-9]+[a-z]?\]'

hygiene_profile_ref_exempt() {
  case "$1" in
    agent-profiles/*|docs/presentations/*) return 0 ;;
    scripts/dev/link-agent-profile.sh) return 0 ;;
    skills/repo-hygiene/*) return 0 ;;
  esac
  return 1
}

# hygiene_check_profile_refs ROOT FILE... ; sets HYGIENE_PROFILE_REF_FAILS
hygiene_check_profile_refs() {
  local root="$1"
  shift
  HYGIENE_PROFILE_REF_FAILS=0
  local rel hits
  for rel in "$@"; do
    [[ -f "$root/$rel" ]] || continue
    hygiene_profile_ref_exempt "$rel" && continue
    case "$rel" in
      *.md|*.mdx|*.sh|*.py|*.lua|*.toml|*.json|*.txt) ;;
      *) continue ;;
    esac
    hits="$(grep -nE "$HYGIENE_PROFILE_REF_RE" "$root/$rel" 2>/dev/null | head -n 5 || true)"
    if [[ -n "$hits" ]]; then
      printf 'FAIL %s: cites a versioned agent profile (use the rule owner or agent-profiles/current/)\n' "$rel"
      printf '%s\n' "$hits" | cut -c1-200 | sed 's/^/  /'
      HYGIENE_PROFILE_REF_FAILS=$((HYGIENE_PROFILE_REF_FAILS + 1))
    fi
  done
}
