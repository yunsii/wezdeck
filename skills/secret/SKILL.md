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

CLI: `wezdeck secret`. Files: `~/.config/wezdeck/secrets/<name>.env` (0600),
not exported to agents. Background: `docs/secrets.md` in the wezdeck checkout.

## Rules

1. **Never see or pass a value.** No `cat` / `grep` / Read on secret files, no
   `env` / `printenv` / `set` dumps, no value in a command line, file or
   message. To test that a variable is set: `[[ -n "${NAME:-}" ]]`. To list
   names: `compgen -e`, never `env | sed`.
2. **The user types values.** `set` needs their terminal: load `human-run` and
   hand them the command. If they paste a value in chat, say it is now in the
   transcript and suggest replacing it.
3. **A value that got printed is leaked.** Tell the user at once, without
   repeating it, and propose replacing it. Deleting the log is not enough.
4. `gen`, `unset`, `import` change what other programs read: name those
   programs first and get a yes.
5. **Other repositories do not know this tool.** Their scripts, docs and CI
   read a plain environment variable and fail clearly when it is missing. No
   `wezdeck` call and no secret path in them: whoever runs the command wraps
   it (`wezdeck secret run NAME -- pnpm run deploy`).

## Commands

| To | Run |
| --- | --- |
| See what exists, and what is still exported to every agent | `wezdeck secret ls` |
| Compare values (head…tail, length, fingerprint) | `wezdeck secret show [NAME]` |
| Use secrets for one command | `wezdeck secret run NAME[,NAME] -- CMD …` |
| Add or replace a value (the user, in a terminal) | `wezdeck secret set NAME KEY` |
| Store a random value nobody sees | `wezdeck secret gen NAME KEY` |
| Remove a key | `wezdeck secret unset NAME KEY` |
| Stop exporting `shell-env.d/NAME.env` | `wezdeck secret import NAME` |

`run` replaces the values in the command's output with `<KEY>` when no
terminal is attached. An encoded or split value still gets through, so do not
run commands whose purpose is to print credentials. In a pipeline, quote the
whole of it: `run NAME -- bash -c '… "$KEY" …'`; outside the quotes your own
shell expands `$KEY`, which is empty.

Replacing a secret: issue the new one at the provider → `set` → restart or
redeploy what reads it → check it works → revoke the old one.
