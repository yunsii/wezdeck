# Local secrets (`wezdeck secret`)

A way for agents to manage this machine's tokens without printing them. Skill:
[`secret`](../skills/secret/SKILL.md).

- **Store:** `~/.config/shell-env.d/<name>.env`, loaded by shells and agents as
  before ([env loading](setup.md#env-loading-model)). The command adds no
  second place and changes no reader; other repositories keep reading plain
  environment variables.
- **Look:** `ls` gives names; `show` gives head…tail, length and fingerprint.
- **Change:** `set` reads a hidden prompt (or `--stdin` from the user's own
  pipe), `gen` stores a random value unseen, `unset` removes a key. Values are
  never arguments. A file with shell code in it is refused.
- **Run:** `run NAME -- CMD` gives one command the stored values, for a shell
  that started before a change. Without a terminal, a value in its output
  comes out as `<KEY>`.

**Limit.** Agents still have these variables in their environment, so
`printenv` in an agent shows them. The skill tells agents not to; nothing
enforces it. Keeping secrets out of agents' environments was built and dropped
on 2026-12-16: it broke scripts elsewhere that expect the variable.
