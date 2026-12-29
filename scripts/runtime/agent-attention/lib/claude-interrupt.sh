#!/usr/bin/env bash
# Claude user-interrupt detection for attention-prompt-watcher.sh.
# Esc / Ctrl+C on a Claude prompt (AskUserQuestion, permission dialog) or
# mid-turn writes a "[Request interrupted by user…]" user row and returns
# to the input box, but Stop never fires — a watcher that flips waiting →
# running then leaves the session on Working… until the next prompt.
#
# claude_turn_interrupted <session_id> [min_ts_ms]
#   exit 0 when the newest main-chain user/assistant row in the transcript
#   is that interrupt marker; exit 1 otherwise (answered, still running,
#   or no transcript). With min_ts_ms the row must also be that new.

if ! declare -F claude_transcript_path >/dev/null 2>&1; then
  # shellcheck disable=SC1091
  . "$(dirname "${BASH_SOURCE[0]}")/claude-api-error.sh"
fi

claude_turn_interrupted() {
  local sid="$1" min_ts_ms="${2:-0}"
  local path
  path="$(claude_transcript_path "$sid")" || return 1
  [[ -n "$path" && -f "$path" ]] || return 1
  python3 - "$path" "$min_ts_ms" <<'PY'
import json, os, sys
from datetime import datetime

path = sys.argv[1]
min_ts_ms = int(sys.argv[2])
try:
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        if size > 262144:
            f.seek(size - 262144)
            f.readline()
        data = f.read()
except OSError:
    sys.exit(1)


def texts(msg):
    content = (msg or {}).get("content")
    if isinstance(content, str):
        return [content]
    out = []
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                out.append(str(part.get("text") or ""))
    return out


def new_enough(row):
    if min_ts_ms <= 0:
        return True
    try:
        ts = datetime.fromisoformat(str(row.get("timestamp")).replace("Z", "+00:00"))
    except ValueError:
        return False
    return ts.timestamp() * 1000 >= min_ts_ms


interrupted = False
for line in data.splitlines():
    line = line.strip()
    if not line:
        continue
    try:
        row = json.loads(line)
    except Exception:
        continue
    if row.get("type") not in ("user", "assistant") or row.get("isSidechain"):
        continue
    interrupted = row.get("type") == "user" and any(
        t.strip().startswith("[Request interrupted by user") for t in texts(row.get("message"))
    ) and new_enough(row)
sys.exit(0 if interrupted else 1)
PY
}
