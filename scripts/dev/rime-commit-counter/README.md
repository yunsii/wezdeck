# Rime commit counter (WezDeck PoC)

Count **上屏** characters from 小狼毫 / Rime and join them with
`host.foreground` process changes (same privacy posture as foreground
sampling: **no text, no window titles**).

## Install

```bash
scripts/dev/rime-commit-counter/install.sh
```

Install copies the lua module, patches `*.custom.yaml`, **patches
`build/*.schema.yaml`**, and **restarts `WeaselServer`**. It does **not** run
full `WeaselDeployer /deploy` (雾凇全量部署很慢且常挂起 / 返回 -1)。

Path lookup uses Uninstall registry `DisplayIcon` (seconds), not a disk walk.

Log files (Windows), one per local day:

`%LOCALAPPDATA%\wezterm-runtime\state\rime-commits\YYYY-MM-DD.jsonl`

Each line: `{"ts":"…Z","chars":N,"source":"rime_commit"}`. Readers open only
the days they need (the habit report reads its window ±1 day). The Windows
Runtime's `/api/v1/rime/stats` sums each past day once and re-reads only the
file that grew; it deletes days older than 365 days once a day (runtime.log
`rime commit days pruned`). `WEZDECK_RIME_COMMIT_DIR` overrides the directory.

Until 2026-12-02 the counter appended to a single `state\rime-commits.jsonl`
(7.4 MB after 76 days, re-parsed in full on every 5 s poll). `install.sh`
splits it with `migrate-daily.py` after WeaselServer restarts on the new
writer, then keeps it as `rime-commits.jsonl.migrated`.

## Report (optional plugin)

Registered as `habit_report/plugins/rime.py`. Default `--plugins auto`:
detects install/log and runs only then; `--plugins off` disables;
`--plugins rime` forces.

`habit-report` / `habit-weekly` expose `plugins.rime` (and alias `rime_commits`):

| Bucket | Meaning |
| --- | --- |
| `wezterm.agent.claude` / `.codex` / `.grok` | OS WezTerm + focused agent pane |
| `wezterm.shell` | OS WezTerm + focused non-agent pane |
| `wezterm` | OS WezTerm but no pane-focus edge yet |
| `code` / `chrome` | editor / browser family (collapsed) |
| `Feishu` / `explorer` / … | other OS apps — **process name as bucket** (not folded into `other`) |
| `unknown` | no matching `host.foreground` edge |

Reports also expose **`by_process`**: raw OS process names from
`helper.log` (`wezterm-gui`, `chrome`, `Feishu`, …). Join reads
`helper.log` **and** rotated `helper.log.N` so a week is not truncated to
the current rotation file.

Pane focus timeline: `tmux-focus-emit.sh` appends
`<runtime>/state/wezterm-pane-focus.jsonl` on focus **change** (role + cmd
basename only). Each append is one JSON object **plus newline** (bash
`$(…)` must not own the trailing `\n`, or the file becomes a single
concatenated blob). Habit parsers also accept historical concatenated
blobs. Switch panes once after upgrade to start sampling.

## Compare with habit `typed_chars`

- **Rime chars** ≈ Chinese (and other) commits through the IME.
- **typed_chars** ≈ session user feed minus protocol injection and \`\`\` fences.
- Paste / English ASCII / non-Rime input explain most gaps.
- Character mass is often a few long feeds (`char_buckets`); most turns stay
  short (`lt_200`).
