---
name: ux-patrol
description: >
  Read-only web UX patrol (platform skill): walk a web app like a person on
  desktop and mobile device profiles with `wezdeck ux-patrol`, signed out or
  signed in, and report what a person would feel — long animation frames,
  dropped scroll frames, layout shifts, overflow and sideways scrolling, small
  tap targets, overlap, console and hydration errors, duplicate requests —
  with evidence. Use when the user says 体验巡检 / UX 巡检 / 跑一下巡检 /
  看看页面卡不卡 / 移动端体验怎么样 / ux-patrol, or asks to compare a page
  signed in and signed out. A repository may add a thin skill on top with its
  scenarios, report location and sharing rules; load that one when it exists.
---

# ux-patrol (platform skill)

Engine and rule definitions: `$WEZDECK_REPO/docs/ux-patrol.md`. This skill is
how to run it and how to read it; it does not repeat the rules.

## 1. Before a run

- `wezdeck ux-patrol selfcheck` must pass (every rule fires on its fixture,
  clean pages stay clean, login state reaches the page, no write reaches the
  server). If it fails, report the failures and do not run against the
  target.
- The scenario must carry `readonly` (`block_hosts` for the target's
  telemetry, `never_click` for anything that creates, pays, uploads or
  deletes). No `readonly`, no run.
- `browser: windows` opens a visible Chrome on the Windows host (own
  profile, real GPU and vsync). Tell the user before starting: do not lock
  the screen, keep the window in front and uncovered for those minutes; a
  hidden page voids the run (`setup_errors`). When nobody is at the
  machine, add `--browser headless` and say so in the report.
- Frame and long-task numbers measure the host too: do not run builds or a
  second patrol at the same time. A `host load` warning means the frame
  numbers of that run are not comparable.

## 2. Signed in

The engine has no accounts. A scenario's `auth` block names where a session
comes from (`docs/ux-patrol.md`, Login state):

- `ego`: the user's own session in the local Ego browser, read without
  visiting the site. Ego refuses cookie reads until the user enables
  `ego://flags/#allow-ego-node-cdp-cookie-reads` and relaunches Ego; that
  flag lets any local script read every site's cookies. Explain this and
  let the user decide; never enable it for them.
- `command`: any command that prints a storageState on stdout (a team's
  test-account service, a password manager). Secrets stay out of the
  command line: it is saved in the run's `config.json`.
- `file`: a storageState file the user manages.

Rules:

- Never sign in for the user and never type a password: a login is a write.
  If the session is missing or expired (`not signed in`, `no login state`),
  ask the user to sign in at the source, then run again.
- Give the scenario a `signed_in` selector so an expired session stops the
  run instead of measuring the signed-out page.
- Prefer a test account over the user's real one when the site has one: a
  site that rotates its session on a GET could sign the source browser out.
- Evidence of a signed-in run shows the account: keep it local, crop or
  leave out personal data before sharing screenshots.
- To compare, run the same scenario twice: as is, and with `--auth off`
  (output directory suffixed `-signed-out`).

## 3. Run

```bash
wezdeck ux-patrol run --scenario <file>.yaml [--device desktop-1440,android-mid] [--auth off]
```

Each device × locale × theme runs 3 times; only issues seen in most runs are
kept. The last line `out:` is the run directory: `summary.json`
(candidates, metrics, blocked requests, `auth`, `cpu_calibration`) and
`evidence/<device>/` (`marks.json`, viewport shots, crops, frames around
drops). Evidence paths are relative to the run directory.
Exit 0 clean, 1 candidates, 2 setup error (read `setup_errors`).

## 4. Read the result

Check every candidate against its evidence before calling it a finding:

- Open `evidence.crop` and confirm a person would see it; mark anything you
  cannot see as unconfirmed and leave it out of the conclusion.
- `guard_interference: possible`: a write was blocked in the same step, so a
  duplicate request may be the page retrying; not the site's bug unless it
  reproduces without the interference.
- `loaf-over-budget`: `evidence.scripts` names the script; say whether it is
  first-party code or a third-party tag.
- Desktop `small-target` with `too_close_to`: check that neighbour is really
  next to it; if not, record a false positive for the engine.
- Mobile CPU is calibrated to a tier (mid 1000 ≈ Pixel 5, low 264 ≈ Moto G4
  Power 2022), so the multiplier depends on the host. Write "mid tier (3.9×
  on this host)", not a fixed multiplier. A tier marked `unstable`, or a
  host speed warning, means that run's mobile numbers are not compared with
  other runs. Throttling covers the main thread only; GPU and heat are not
  modelled.
- `blocked`: confirm no write got through. A read-only query blocked
  because it is a POST and needed for rendering is a proposal for
  `allow_post`; the user decides before the scenario changes.
- A console error caused by blocked telemetry goes into `ignore_errors`,
  with a line in the report.

## 5. Human review

When a person should accept the findings (before a report goes out, or
when they ask to check), start `wezdeck ux-patrol serve --run <out>` in the
background and give them the printed URL (local only, tokenized). They
confirm or reject each mark on its screenshot (`Y` / `N`, `?` lists the
keys) and box what was missed (`R`);
the result is `<out>/review.json`. Stop the service when they are done.
Details: `$WEZDECK_REPO/docs/ux-patrol-review.md`.

When checking a page by hand (no engine run, e.g. a signed-in page in the
user's browser), save the screenshots and write a `marks.json` with
`source: agent` marks in the same layout, so the same page reviews it.

## 6. Report

Unless a repository skill says where reports live, write one Markdown file
next to the run and give the user its path:

With a `review.json`, only confirmed marks and hand boxes are findings;
false positives go to a short engine-work list; unreviewed marks are
labelled unreviewed. For images, run `wezdeck ux-patrol annotate <out>` and
use `annotated-*.png` (boxes and numbers match the mark list).

1. One-line conclusion; scope (scenario, devices, repeats, engine commit,
   browser version, `render`, `display_hz`, signed in or out and the
   source).
2. Desktop and mobile sections, most severe first; an issue on both is one
   entry listing the devices. Each entry: what a person sees, evidence,
   metric against budget, how to verify a fix.
3. Metrics per device: LCP, FCP, CLS, long tasks, dropped frames per scroll
   step.
4. Blocked requests and `allow_post` proposals; ignored errors.
5. Difference from the previous report of the same scenario, if any.
