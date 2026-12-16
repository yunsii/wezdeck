---
name: secret
description: >
  This machine's tokens, passwords and API keys (platform skill). Use when a
  command needs a token (CLOUDFLARE_API_TOKEN, CNB_TOKEN …), when the user says
  密钥 / 密码 / token 存哪 / 加个密钥 / 换密钥 / 轮换 / 有哪些密钥, when a
  command fails because a token is missing, or before printing environment
  variables or a config file that may hold one. Values never enter the
  conversation. CNB pipeline secrets live in the CNB secrets repository
  (fe1 `cnb-env`), not here.
---

# secret (platform skill)

CLI: `wezdeck secret`. It manages `~/.config/shell-env.d/<name>.env`, which
shells and agents load on start, so most commands already have the variable.

## Rules

1. **Never see or pass a value.** No `cat` / `grep` / Read on those files, no
   `env` / `printenv` / `set` dumps (a name filter is easy to get wrong), no
   value in a command line, file or message. To test that a variable is set:
   `[[ -n "${NAME:-}" ]]`. To list variable names: `compgen -e` in bash.
2. **The user types values.** `set` needs their terminal: load `human-run` and
   hand them the command. If they paste a value in chat, say it is now in the
   transcript and suggest replacing it.
3. **A value that got printed is leaked.** Tell the user at once, without
   repeating it, and propose replacing it. Deleting the log is not enough.
4. `set`, `gen` and `unset` change what other programs read: name those
   programs first and get a yes.
5. Other repositories read plain environment variables. Do not put `wezdeck`
   or a path to these files in them.

## Commands

| To | Run |
| --- | --- |
| See which secrets exist | `wezdeck secret ls` |
| Compare values (head…tail, length, fingerprint) | `wezdeck secret show [NAME]` |
| Add or replace a value (the user, in a terminal) | `wezdeck secret set NAME KEY` |
| Store a random value nobody sees | `wezdeck secret gen NAME KEY` |
| Remove a key | `wezdeck secret unset NAME KEY` |
| Use the stored value now, masked in the output | `wezdeck secret run NAME -- CMD …` |

Use `run` after a change (this shell still has the old value) or when a
command may echo its token. An encoded or split value still gets through. In a
pipeline, quote the whole of it: `run NAME -- bash -c '… "$KEY" …'`.

Replacing a secret: issue the new one at the provider → `set` → restart or
redeploy what reads it → check it works → revoke the old one.
