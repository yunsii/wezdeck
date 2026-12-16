#!/usr/bin/env bash
# Remote access to collab tickets from a phone / tablet (docs/remote-access.md).
#
# One user unit keeps `wezdeck-host relay` connected to the HostRelay Durable
# Object on wezdeck.yuns.love (outbound WebSocket; WebRTC signaling rides on
# it). Tokens live in ~/.config/shell-env.d/wezdeck-remote.env (0600):
#   WEZDECK_RELAY_HOST_TOKEN    host → Worker (Bearer)
#   WEZDECK_RELAY_CLIENT_TOKEN  browser → Worker (paired via #pair=…)
#
# Usage:
#   ./scripts/dev/install-remote-relay.sh               # tokens (if missing) + install + start
#   ./scripts/dev/install-remote-relay.sh --push-secrets  # wrangler secret put both tokens
#   ./scripts/dev/install-remote-relay.sh --pair        # print the phone pairing link + QR
#   ./scripts/dev/install-remote-relay.sh --check       # unit + presence, no writes
#   ./scripts/dev/install-remote-relay.sh --devices     # devices waiting for approval / approved
#   ./scripts/dev/install-remote-relay.sh --approve <id>  # let that device read and write
#   ./scripts/dev/install-remote-relay.sh --revoke <id>   # cut its reads and writes at once
#   ./scripts/dev/install-remote-relay.sh --uninstall
#   ./scripts/dev/install-remote-relay.sh --tokens      # only create the token file (macOS: then install-launchd.sh relay)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BIN="$REPO_ROOT/native/wezdeck-host/bin/wezdeck-host"
ENV_FILE="$HOME/.config/shell-env.d/wezdeck-remote.env"
UNIT_DIR="${SYSTEMD_USER_UNIT_DIR:-$HOME/.config/systemd/user}"
UNIT="wezdeck-relay.service"
NEXT_UNIT="wezdeck-relay-next.service"
SLOT_A="$REPO_ROOT/native/wezdeck-host/bin/wezdeck-host.a"
SLOT_B="$REPO_ROOT/native/wezdeck-host/bin/wezdeck-host.b"
ORIGIN="${WEZDECK_REMOTE_ORIGIN:-https://wezdeck.yuns.love}"

MODE=install
case "${1:-}" in
  '') ;;
  --push-secrets) MODE=push ;;
  --pair) MODE=pair ;;
  --check) MODE=check ;;
  --prepare-slots) MODE=prepare ;;
  --devices) MODE=devices ;;
  --approve) MODE=approve; DEVICE_ID="${2:-}" ;;
  --revoke) MODE=revoke; DEVICE_ID="${2:-}" ;;
  --uninstall) MODE=uninstall ;;
  --tokens) MODE=tokens ;;
  -h|--help) sed -n '2,/^set -/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
  *) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
esac

ensure_tokens() {
  [[ -f "$ENV_FILE" ]] && return 0
  mkdir -p "$(dirname "$ENV_FILE")"
  umask 077
  {
    printf '# wezdeck remote access (docs/remote-access.md); rotate: delete, rerun install + --push-secrets\n'
    printf 'WEZDECK_RELAY_HOST_TOKEN=%s\n' "$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)"
    printf 'WEZDECK_RELAY_CLIENT_TOKEN=%s\n' "$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  printf 'wrote %s\n' "$ENV_FILE"
}

load_tokens() {
  # shellcheck disable=SC1090
  set -a; source "$ENV_FILE"; set +a
}

unit_text() {
  local binary="$1"
  cat <<EOF
[Unit]
Description=WezDeck: keep the remote-access relay connected (wezdeck-host relay)
Documentation=file://$REPO_ROOT/docs/remote-access.md
After=network-online.target

[Service]
Type=simple
EnvironmentFile=$ENV_FILE
# ticket api resolves the repo and python3 from these (no login shell here).
Environment=WEZDECK_REPO=$REPO_ROOT
Environment=PATH=$HOME/.local/bin:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.fnm/aliases/default/bin:$HOME/.grok/bin:$HOME/.codex/bin:/usr/local/bin:/usr/bin:/bin
Environment=WEZDECK_RELAY_STANDBY=1
ExecStart=$binary relay
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
}

write_units() {
  mkdir -p "$UNIT_DIR"
  unit_text "$SLOT_A" > "$UNIT_DIR/$UNIT"
  unit_text "$SLOT_B" > "$UNIT_DIR/$NEXT_UNIT"
  systemctl --user daemon-reload
}

case "$MODE" in
  install|prepare|check|uninstall)
    if [[ "$(uname -s)" == Darwin ]]; then
      echo "install-remote-relay.sh: systemd user units only; on macOS run --tokens, then scripts/dev/install-launchd.sh relay" >&2
      exit 2
    fi
    ;;
esac

case "$MODE" in
  tokens)
    ensure_tokens
    ;;
  install)
    ensure_tokens
    if [[ "${WEZDECK_RELAY_SKIP_BUILD:-}" != 1 ]]; then
      "$REPO_ROOT/native/wezdeck-host/build.sh"
    else
      [[ -x "$BIN" ]] || { echo "relay: prebuilt binary missing" >&2; exit 1; }
    fi
    install -m 755 "$BIN" "$SLOT_A"
    write_units
    systemctl --user disable --now "$NEXT_UNIT" >/dev/null 2>&1 || true
    systemctl --user enable "$UNIT" >/dev/null
    systemctl --user restart "$UNIT"
    printf 'installed %s; logs: journalctl --user -u %s, relay.log next to wsl-bridge.log\n' "$UNIT" "$UNIT"
    ;;
  prepare)
    [[ -x "$SLOT_A" && -x "$SLOT_B" ]] || {
      echo 'relay: both slot binaries must be staged before preparing units' >&2
      exit 1
    }
    write_units
    ;;
  push)
    load_tokens
    # shellcheck disable=SC1091
    source "$REPO_ROOT/scripts/runtime/runtime-env-lib.sh"
    runtime_env_load_secret cloudflare
    cd "$REPO_ROOT/web"
    printf '%s' "$WEZDECK_RELAY_HOST_TOKEN" | corepack pnpm exec wrangler secret put RELAY_HOST_TOKEN
    printf '%s' "$WEZDECK_RELAY_CLIENT_TOKEN" | corepack pnpm exec wrangler secret put RELAY_CLIENT_TOKEN
    printf '%s' "$WEZDECK_RELAY_CLIENT_TOKEN" | corepack pnpm exec wrangler secret put RELAY_CLIENT_TOKEN -c wrangler.relay.jsonc
    ;;
  pair)
    load_tokens
    invite="$(python3 - <<'PY'
import datetime, fcntl, hashlib, json, os, secrets
path = os.path.expanduser(os.environ.get("WEZDECK_REMOTE_DEVICES", "~/.config/wezdeck/remote-devices.json"))
os.makedirs(os.path.dirname(path), exist_ok=True)
lock = open(path + ".lock", "a")
fcntl.flock(lock, fcntl.LOCK_EX)
try:
    store = json.load(open(path))
except FileNotFoundError:
    store = {"approved": [], "pending": []}
raw = secrets.token_urlsafe(18)
now = datetime.datetime.now(datetime.timezone.utc).astimezone()
expires = now + datetime.timedelta(hours=24)
invites = list(store.get("invites") or [])
invites.append({
    "hash": hashlib.sha256(raw.encode()).hexdigest(),
    "created_at": now.isoformat(timespec="seconds"),
    "expires_at": expires.isoformat(timespec="seconds"),
})
if len(invites) > 20:
    kept, drop = [], len(invites) - 20
    for inv in invites:
        if drop > 0 and inv.get("used_by"):
            drop -= 1
            continue
        kept.append(inv)
    invites = kept[-20:]
store["invites"] = invites
store.setdefault("approved", [])
store.setdefault("pending", [])
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(store, f, indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
print(raw)
PY
)"
    url="$ORIGIN/console/collab#pair=$WEZDECK_RELAY_CLIENT_TOKEN&invite=$invite"
    printf 'Open on the phone / tablet (stores the token; single-use approval invite valid 24h):\n%s\n\n' "$url"
    # @paulmillr/qr (web devDependency, zero deps, no npx round trip): its
    # "ascii" output is half blocks with light modules as blocks, so it scans
    # as-is on a dark terminal (~45 cols).
    if ! (cd "$REPO_ROOT/web" && node --input-type=module -e \
      'import qr from "@paulmillr/qr"; console.log(qr(process.argv[1], "ascii"))' "$url" 2>/dev/null); then
      printf '(QR unavailable: run corepack pnpm install in web/; open the link above instead)\n'
    fi
    ;;
  devices|approve|revoke)
    # Device keys live in ~/.config/wezdeck/remote-devices.json (written by
    # `wezdeck-host relay` when a phone taps 启用写入; see remote_session.go).
    DEVICE_ID="${DEVICE_ID:-}" MODE="$MODE" python3 - <<'PY'
import datetime, fcntl, json, os, sys, unicodedata
path = os.path.expanduser(os.environ.get("WEZDECK_REMOTE_DEVICES", "~/.config/wezdeck/remote-devices.json"))
os.makedirs(os.path.dirname(path), exist_ok=True)
# same lock as the relay (remote_session.go lockDevices): no lost update
# between a phone registering and an approve / revoke here
lock = open(path + ".lock", "a")
fcntl.flock(lock, fcntl.LOCK_EX)
def safe(text):
    # device names come from the phone: never print control characters
    return "".join(c for c in str(text) if unicodedata.category(c)[0] != "C")
try:
    store = json.load(open(path))
except FileNotFoundError:
    store = {"approved": [], "pending": []}
mode, wanted = os.environ["MODE"], os.environ["DEVICE_ID"]
def show():
    # one line per device: state, id, what it is (browser · OS · model from
    # its info, else the old name), added, last seen — a device unseen for
    # days is the one to revoke
    for state in ("pending", "approved"):
        for d in store.get(state) or []:
            info = d.get("info") or {}
            what = " · ".join(x for x in (info.get("browser"), info.get("os"), info.get("model")) if x) or d.get("name") or "?"
            if info.get("standalone"):
                what += " (app)"
            seen = d.get("seen_at") or "-"
            print(f"{state:9} {safe(d['id'])}  {safe(what):36} added {safe(d.get('at', ''))[:16]}  seen {safe(seen)[:16]}")
    if not (store.get("pending") or store.get("approved")):
        print("no devices yet: on the phone open 我的 › 设备授权 › 申请授权")
    now = datetime.datetime.now(datetime.timezone.utc)
    open_invites = 0
    for inv in store.get("invites") or []:
        if inv.get("used_by"):
            continue
        exp = inv.get("expires_at")
        if exp:
            try:
                if datetime.datetime.fromisoformat(exp).astimezone(datetime.timezone.utc) < now:
                    continue
            except ValueError:
                pass
        open_invites += 1
    if open_invites:
        print(f"invites   {open_invites} unused pairing invite(s) active")
if mode == "devices":
    show(); sys.exit(0)
if not wanted:
    sys.exit("usage: --approve|--revoke <device id> (see --devices)")
if mode == "approve":
    hit = [d for d in store.get("pending") or [] if d["id"] == wanted]
    # The page shows its id before the relay has written the request (a
    # cold Worker after a fresh build took seconds; cdp approvals failed with
    # "no pending device" on the first run after each build, 2026-12-01).
    # Wait a little for it, lock released so the relay can write.
    import time
    deadline = time.monotonic() + float(os.environ.get("WEZDECK_APPROVE_WAIT_S", "10"))
    if not hit and time.monotonic() < deadline:
        print(f"waiting for device {safe(wanted)} to request access…", file=sys.stderr)
    while not hit and time.monotonic() < deadline:
        fcntl.flock(lock, fcntl.LOCK_UN)
        time.sleep(0.25)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            store = json.load(open(path))
        except (FileNotFoundError, json.JSONDecodeError):
            store = {"approved": [], "pending": []}
        hit = [d for d in store.get("pending") or [] if d["id"] == wanted]
    if not hit:
        sys.exit(f"no pending device {wanted}")
    store["pending"] = [d for d in store.get("pending") or [] if d["id"] != wanted]
    store["approved"] = (store.get("approved") or []) + [hit[0]]
else:
    store["approved"] = [d for d in store.get("approved") or [] if d["id"] != wanted]
os.makedirs(os.path.dirname(path), exist_ok=True)
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(store, f, indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
show()
PY
    ;;
  check)
    systemctl --user is-active "$UNIT" || true
    systemctl --user is-active "$NEXT_UNIT" || true
    [[ -f "$ENV_FILE" ]] && load_tokens
    curl -fsS -m 5 -H "authorization: Bearer ${WEZDECK_RELAY_CLIENT_TOKEN:-}" "$ORIGIN/relay/health" && printf '\n'
    ;;
  uninstall)
    systemctl --user disable --now "$UNIT" 2>/dev/null || true
    systemctl --user disable --now "$NEXT_UNIT" 2>/dev/null || true
    rm -f "$UNIT_DIR/$UNIT" "$UNIT_DIR/$NEXT_UNIT"
    systemctl --user daemon-reload
    printf 'removed %s (tokens kept in %s)\n' "$UNIT" "$ENV_FILE"
    ;;
esac
