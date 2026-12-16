# Local secrets (`wezdeck secret`)

Tokens for programs on this machine. Skill:
[`secret`](../skills/secret/SKILL.md). Decided 2026-12-16 after an agent's
environment listing printed two relay tokens: every file in `shell-env.d` is
exported to every agent, whether it needs the token or not.

- **Store:** `~/.config/wezdeck/secrets/<name>.env` (directory 0700, files
  0600, literal `KEY=VALUE`; `WEZDECK_SECRETS_DIR` overrides). Nothing loads
  it into a shell or an agent.
- **Use:** `wezdeck secret run NAME -- CMD` gives the values to one command.
  Without a terminal its output is filtered: a value comes out as `<KEY>`.
- **Write:** `set` reads a hidden prompt (or `--stdin` from the user's own
  pipe), `gen` stores a random value unseen. Values are never arguments.
- **Move:** `wezdeck secret import NAME` takes `shell-env.d/NAME.env` out of
  the exported set. Change its readers first. Running shells and agents keep
  the old variables until they restart.

**Boundary** (2026-12-16). Only this repository's scripts read the store. Other
repositories depend on a plain environment variable, never on `wezdeck` or a
path under `~/.config`; the caller wraps the command with `secret run`.

**Limit.** This stops accidental printing. An agent runs as the same user and
could read the files if it meant to. There is no encryption, sync or backup.

`shell-env.d` stays the place for plain settings
([env loading](setup.md#env-loading-model)).

| Reader | Finds its secret |
| --- | --- |
| `wezdeck-release.sh` (deploy, rollback), `relay-cf-logs.sh`, `install-remote-relay.sh --push-secrets` | `cloudflare` here, else the environment |
| Relay (`wezdeck-remote.env`) | still `shell-env.d`: systemd and the installer read that path |
