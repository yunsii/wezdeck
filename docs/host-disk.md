# Host Disk Space

Use this doc for host disk headroom on the Windows volume that backs the WSL
`ext4.vhdx` **and** the Windows system volume (`C:`): sparse-VHD trap, reclaim /
compact, the disk guard (`SystemDisk·…` / `WslDisk·…`), history curves, OEM inventory, and the
[system-disk triage playbook](#system-disk-c-triage).

Operator entry / other diagnostics: [`diagnostics.md`](./diagnostics.md). Guest
memory / OOM: [`guest-oom.md`](./guest-oom.md). The sampler reads host avail
through `/mnt/<drive>`; if the shell spams `wsl: Failed to translate 'C:\…'` or
`/mnt/d` is a fake guest directory, fix Windows-drive automount first —
[`development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate`](./development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate).


The distro lives on a fixed-size host volume, and the failure mode is the same shape as guest OOM: nothing warns you until everything stops. Reference incident (2026-07-25): `D:` (256 GB) reached **331 MB free**. `ext4.vhdx` was 228.4 GiB while the guest filesystem inside it held only 191 GiB.

**The load-bearing fact: deleting files inside WSL does not return a single byte to the host.** WSL's `ext4.vhdx` is a dynamically expanding VHDX — it grows on demand and *never* shrinks on its own. Every cleanup you have ever run inside the distro is still occupying host blocks. Check the gap with two numbers:

```bash
df -h /                                   # what the guest actually uses
ls -l --si /mnt/d/WSL/<Distro>/ext4.vhdx  # what the host actually gives up
```

### Do not enable sparse VHD

`wsl --manage <distro> --set-sparse=true` looks like the obvious fix — it makes the vhdx an NTFS sparse file so discards punch holes and space returns automatically at `wsl --shutdown`. **Microsoft disabled it by default because it can corrupt data** ([WSL#13075](https://github.com/microsoft/WSL/issues/13075)); enabling it now requires an explicit `--allow-unsafe`, and as of mid-2026 the underlying issue is not resolved ([#12103](https://github.com/microsoft/WSL/issues/12103), [#10609](https://github.com/microsoft/WSL/issues/10609)).

Two second-order traps make it worse than it first looks:

- **Turning it on removes the manual fallback.** `Optimize-VHD` refuses to touch a sparse vhdx ("must not be sparse"), so a disk that fails to auto-shrink can no longer be compacted by hand either — [a documented dead end](https://learn.microsoft.com/en-us/answers/questions/1526083/in-wsl2-with-sparse-vhd-the-storage-usage-does-not).
- **Turning it back off is expensive.** `--set-sparse false` refills every hole, which needs the full uncompacted size free on the host; [#11664](https://github.com/microsoft/WSL/issues/11664) is someone losing 50 GB+ to a failed conversion.

Stay non-sparse and compact periodically instead. That is also where the community converged (Hanselman, Rees-Carter, et al).

### Reclaim procedure

For this workstation, `scripts/dev/wsl-reclaim-restart.sh --dry-run` reports
the resolved distro, VHDX path, Windows user, keepalive task, Web origin and
active agent turns. `--smoke` stages and launches the real Windows worker,
tests its NTFS status handshake, snapshots tmux and runs the same service/Web
health checks while WSL stays up; it skips cache cleanup, TRIM and compaction.
The actual command refuses to stop WSL while any turn is
running or waiting; `--force-stop` explicitly permits interrupting them. The
interactive command needs a real terminal for `sudo fstrim`.
`--noninteractive` moves TRIM into the Windows worker, which invokes only
`/sbin/fstrim -av` as the selected WSL distro's root user before compaction;
the Windows preflight first checks that this root call is available. Either
path must be approved with the understanding that all WSL processes stop.
The script clears only the Go build cache, snapshots tmux, runs `sudo fstrim`, and
hands compaction to a Windows PowerShell worker. The worker checks that the
VHDX matches the distro's Windows registry path before WSL stops, then
compacts, starts `WezDeck WSL Keepalive`, and waits for the tmux restore,
systemd relay, authenticated `/relay/health` host connection, Windows Runtime
and all Web session IDs captured before stopping. Sessions that had a pane
must regain a pane. If the Web check finds missing session IDs after tmux
restore, the worker runs one reconciliation pass and records its outcome. Blank Web conversations must return with the same temporary ID so the browser can reopen its draft. `--restart-only` exercises this workflow by terminating
and restarting just the selected distro, with no cache cleanup, TRIM or
compaction. Before terminating it, the worker checks that the snapshot
contains the IDs of Web sessions that have panes. `--smoke` reports this
comparison as `web_sessions_missing_in_snapshot` while leaving WSL running. A
compaction run still proceeds when that list is non-empty, and the recovery
check skips those IDs (they cannot return by themselves) and counts them as
`not_in_snapshot=N` in `verify_output`; reopen them with the Web relay
command. Its progress
and before/after byte counts stay on NTFS at
`%LOCALAPPDATA%\wezterm-runtime\state\disk-reclaim\status.json`, readable
after WSL restarts. `scripts/dev/wsl-reclaim-restart.sh --status` reads it:
success includes start/update time, duration, active-turn count, snapshot
window count, D-drive free bytes and VHDX size before/after, reclaimed bytes,
compact exit code, Keepalive task state and each recovery check. Failure
includes its stage, reason, exit code, available before/after measurements
and any attempted WSL restart result. A preflight refusal is recorded there
once the Windows runtime state directory has been resolved; malformed CLI
arguments that cannot reach that directory report only in the terminal.
The distro, vhdx and keepalive task come from `--target main|lab`; see
[distro targets](#distro-targets). Override one of them with `--distro`,
`--vhdx`, `--keepalive-task`, `--wsl-user` or `--web-origin`. The browser
reconnects through its existing retry path once the host relay is back; the
worker verifies host connectivity, not each individual browser tab.
The Windows worker changes to a Windows-native working directory before
stopping WSL; otherwise the inherited `\\wsl.localhost` directory disappears
and even a successful compact cannot launch `wsl.exe` for verification.
The WSL-side PowerShell and `cmd.exe` wrappers also launch from `/mnt/c/Windows`:
if those executables exist but report `Invalid argument` after a restart,
Windows may be unable to access the caller's WSL UNC working directory. A
successful probe from `/mnt/c/Windows` distinguishes this from disabled
interop; it does not require another WSL shutdown.

The Web **主机 › 资源** section reads the same disk-guard status as
`SystemDisk·` / `WslDisk·`, plus the OOM guard's WSL memory and load-average
sample. It shows the free and total space of both physical volumes. WSL's
virtual 1 TB filesystem size is never treated as D: capacity. Instead, the
guard reports it as `guest_size_bytes`, and the page shows it on the VHDX line
as the virtual disk cap. The cap turns to the waiting color when it is larger
than the volume that holds the vhdx; see
[why the vhdx keeps growing](#why-the-vhdx-keeps-growing-after-cleanup).
At 80% disk use or guard warn/crit,
an on-demand inventory measures known regenerable caches and `.next`/`.turbo`
build output in project worktrees. The scan is bounded and only offers review
candidates; it does not delete files. The Web dependency candidate counts real
worktree installs and measures them in one `du` invocation so hardlinks are
deduplicated across those directories; package-store links can still make
actual deletion savings smaller than the shown size. Each status has a producer
heartbeat: stale data is hidden, and missing fields from older hosts show as
unavailable instead of breaking the page.

WSL's `--manage … --compact` uses a console progress indicator but exposes no
stable percent value to this workflow ([upstream callsite](https://github.com/microsoft/WSL/blob/master/src/windows/common/WslClient.cpp)).
During compaction the Windows worker samples elapsed time, VHDX file size and
D: free space every two seconds. The Web page reports observed byte changes,
which may remain zero until the operation finishes; it does not estimate a
percentage from the initial VHDX gap.

An approved WezDeck Web device can also start this fixed job from
**我的 → 快捷控制 → WSL 磁盘**. The confirmation states that every WSL session
will stop; the signed request records the initiating device ID and returns a
task ID. In this path the Windows worker performs `/sbin/fstrim -av` as the
specified distro's root user, then compacts and restarts. Progress is written
to NTFS while WSL is down. When the relay reconnects, it sends the latest
phase only to the initiating device; the Web view also refetches status to
recover any missed events. A local loopback page uses the same status file
with polling when no paired relay channel exists.

Order matters — compacting before trimming reclaims nothing, and every step after the first requires the distro to be fully stopped.

1. **Delete inside the guest** (see inventory below).
   Before intentionally stopping WSL for compaction, run `scripts/runtime/tmux-session-persist.sh save` when tmux session persistence is installed. The WSL startup service will rebuild managed windows from that snapshot; in-flight agent work still needs review.
2. **`sudo fstrim -av`** — marks freed blocks as discardable. **This is the step that determines how much compaction reclaims**, not a precaution: the host cannot read the guest's ext4, so the TRIM record is its only evidence of which blocks are dead (see the mode note in step 4). The root mount already carries `discard` so most of it happens continuously, but run it anyway — it is cheap and idempotent. It reports *all* free space on each run, not a delta, so a large number is not evidence that continuous discard was broken.
3. **Stop the distro** from Windows. Prefer `wsl --manage <Distro> --compact` on WSL 3.0.1+ (it force-terminates, discard-checks, then compacts in one shot). Otherwise `wsl --shutdown` then step 4. Either path kills every tmux session, every agent pane, and the OpenClaw gateway — an agent inside the distro cannot perform it.
4. **Compact** (only if you used `wsl --shutdown` instead of `--compact`), in an elevated PowerShell:

   ```powershell
   Optimize-VHD -Path "D:\WSL\<Distro>\ext4.vhdx" -Mode Full
   ```


   **`-Mode Full` does not actually run as Full here, and that is fine.** [Per the cmdlet docs](https://learn.microsoft.com/en-us/powershell/module/hyper-v/optimize-vhd), `Full` (zero detect + block reclaim) is only permitted when the VHDX is attached read-only; after `wsl --shutdown` it is fully detached, so the call silently degrades to `Prezeroed` (block reclaim only). Nothing is lost — **zero detect is useless against ext4**, which frees blocks by updating metadata and never writes zeros, and Windows cannot enumerate free space inside a non-NTFS guest filesystem the way it can for NTFS. The docs call this case out under `Prezeroed`.

   The consequence is that **block reclaim is the whole operation, and its only input is the TRIM/discard record the guest sent down.** That is what makes step 2 load-bearing rather than optional: skip `fstrim` and compaction just repacks blocks with barely any size change. `-Mode Prezeroed` is the honest spelling of what runs; `Full` is kept above only because it is what every guide prints.

   Falls back to `diskpart` when the Hyper-V module is absent — in-place, needs no scratch space:

   ```
   diskpart
   select vdisk file="D:\WSL\<Distro>\ext4.vhdx"
   attach vdisk readonly
   compact vdisk
   detach vdisk
   exit
   ```

Backing up the vhdx first is the standard advice and is often **not achievable here** — a 228 GiB file has nowhere to go on a host whose largest free volume is 56 GB. Both compaction paths mount read-only, which is the mitigation; note it as accepted risk rather than pretending the step was done.

### What actually accumulates

Measured 2026-07-25 across `~/work` and `~/github`; 96 GiB of the 191 GiB in use was regenerable build output.

| Kind | Size | Note |
|---|---|---|
| `.next` | 52 GiB | one project's `.next/dev` alone was 26 GiB |
| `sourcemaps` | 9.4 GiB | single project, gitignored build output |
| `.next-standalone-optimized` | 8.9 GiB | |
| `.turbo` | 10 GiB | task-result cache, 194 dirs |
| rust `target` | 4 GiB | |
| `~/.npm/_cacache` + `_npx` | 5.9 GiB | |
| `~/.cache/pnpm` | 3.1 GiB | metadata cache, not the store |

Inventory without deleting — the `node_modules` prune is required, or the sweep walks into dependency-internal `.next`/`dist` directories that are part of shipped packages:

```bash
find ~/work \( -type d -name node_modules -prune \) -o \
  \( -type d \( -name '.next' -o -name '.turbo' -o -name 'sourcemaps' \) -print -prune \) \
  | tr '\n' '\0' | du -x -c -s -h --files0-from=- | tail -1
```

Three things that will mislead you while measuring:

- **`du` deduplicates hardlinks within a single invocation, not across them.** pnpm's store is hardlinked into every `node_modules`, so `du ~/.local/share/pnpm` and `du ~/work` each claim the same bytes. Deleting `node_modules` therefore frees far less than its apparent size — it is the worst ratio of disruption to reclaimed space on the list, which is why the cleanup above leaves it alone.
- **Build a delete list as absolute paths.** A list of `./relative/paths` fed to `rm` from a different cwd silently matches nothing and reports success. Verify with `grep -cv '^/expected/prefix/' list.txt` before piping it to `xargs -0 rm -rf`.
- **`sudo` cannot be driven from an agent's shell or from a `!`-prefixed session command** — no tty, no askpass. `fstrim`, `apt clean`, and journal vacuuming have to be run by hand in a real terminal.

### Distro targets

Disk-maintenance scripts act on a *target*, resolved by
[`wsl-distro-config-lib.sh`](../scripts/runtime/wsl-distro-config-lib.sh)
from `wezterm-x/local/shared.env`. Values are taken in this order: explicit
env, then `shared.env`, then the default. A linked worktree reads the primary
checkout's file.

| Target | Keys | Default |
|---|---|---|
| `main` | `WEZTERM_WSL_DISTRO`, `WEZTERM_WSL_VHDX_WIN`, `WEZTERM_WSL_KEEPALIVE_TASK` | the distro the checkout runs in; its registry `BasePath\ext4.vhdx`; `WezDeck WSL Keepalive` |
| `lab` | `WEZTERM_WSL_LAB_DISTRO`, `WEZTERM_WSL_LAB_LOCATION`, `WEZTERM_WSL_LAB_VHDX_WIN`, `WEZTERM_WSL_LAB_KEEPALIVE_TASK` | none — unset means no lab; vhdx from the registry, else `<LOCATION>\ext4.vhdx` |

The lab is a throwaway distro for rehearsing reclaim, backup and resize
without stopping the main one. `--compact` and `--resize` only stop the named
distro, never the shared utility VM. A lab target is never guessed, and one
that resolves to the main distro is refused. Test:
`tests/dev/test_wsl_distro_config.sh`.

### Lab distro

[`scripts/dev/wsl-lab.sh`](../scripts/dev/wsl-lab.sh) `create|status|destroy`
builds the `lab` target from [distro targets](#distro-targets): an Ubuntu
install with a 300 GB cap, systemd, tmux, a `wezdeck-lab-mock.service`
loopback HTTP server that stands in for the relay, and a keepalive task with
no trigger. Rehearsed on 2026-12-02 on the E: HDD while the main distro kept
running. These results change the main procedure:

- **A stopped distro keeps its disk attached.** After `--terminate`, the VHD
  stays attached to the shared utility VM. `--resize` and `--set-sparse` then
  fail with "VHD in use, run `wsl --shutdown`", and that would stop the main
  distro too. `--compact` ejects the disk when it finishes, even when it fails.
  Run **compact first, then resize**, and neither step needs a shutdown.
- **The resize floor is `resize2fs -P`, not used space.** The lab estimate
  was about twice the used space: 43 GiB for 19 GiB used, and 55 GiB for
  25 GiB used. A target under that floor is refused (`New size smaller than
  minimum`, `E_FAIL`) and the disk is left untouched. Read the floor on the
  live system with `sudo resize2fs -P <root device>`.
- **Shrinking grows the vhdx while it moves data.** In the lab, compacting took
  the vhdx from 59G to 26.8G; resizing to 56 GiB then moved data and the vhdx
  grew to 29.1G. Keep host headroom during the resize, then compact again.
- **New disks follow `.wslconfig`.** With `[experimental] sparseVhd=true`,
  `--install` creates a sparse disk, which cannot be compacted manually.
  `wsl-lab.sh create` converts it with `--compact` (to eject), then
  `--set-sparse false`. `--import … --vhd` produced a non-sparse copy.
- **`--unregister` deletes the distro's vhdx.** For a restore drill, use
  `--import <name> <dir> <backup.vhdx> --vhd`, which copies the file, never
  `--import-in-place` on the only backup.
- **Timings on the E: HDD, 20 GiB disk:** compact 3–5 min; copy plus two
  SHA256 passes 11 min; import 4.6 min; resize with data moves 50 s. Scale
  them for the main disk.

### Shrink the virtual cap

One downtime puts the cap below the host volume, which ends the growth
described in [why the vhdx keeps growing](#why-the-vhdx-keeps-growing-after-cleanup):

```bash
scripts/dev/wsl-reclaim-restart.sh --force-stop --noninteractive \
  --resize-to 260GB --backup-dir 'E:\wsl-backup\Ubuntu-24.04'
```

Preflight (WSL still running) refuses a target under the `resize2fs -P`
floor plus 5%, a backup directory on the vhdx's volume, or too little free
space on either volume. The worker then trims and compacts as usual, copies
the vhdx to `ext4-<time>.vhdx` while hashing what it reads, re-reads the copy
to confirm the hash (`.sha256` beside it), runs `wsl --manage --resize`, and
compacts again. After the restart it checks that `/` is mounted `rw` and no
larger than the target; if the disk does not come up, it copies the backup
back over the vhdx and restarts. During the backup and resize it holds
`wsl-heal\suppress-until` so the watchdog does not relaunch the distro. A
refused resize leaves the disk untouched and the run ends `failed` with the
WSL output. The backup stays for you to delete. `--target lab` runs the same
path against the [lab](#lab-distro), checking its mock service instead of the
relay, and `--rehearse-restore` (lab only) forces the restore branch.

`--no-backup` (instead of `--backup-dir`) skips the copy and relies on a
[critical backup](#critical-backup) taken first. If the disk then fails its
check, the worker stops the keepalive, leaves the distro stopped, holds the
watchdog off for 24 h and ends `failed` with `disk_failed`; recover by hand.
`--rehearse-disk-failure` (lab, with `--no-backup`) forces that branch.
The probe prints `mount=` / `size=` lines and only those are read: on the
first main run (2026-12-02, 227→144 GiB vhdx, 255 GiB cap, 32 min) wsl.exe
put a `Failed to start the systemd user session for 'root'` warning ahead of
the result, the old line-position parse failed a healthy disk, and the
distro stayed down until started by hand.

Lab rehearsal, 2026-12-02 (25 GiB used, 80→64 GB, backup on another NVMe
volume): compact 2.7 min, backup 3.6 min, backup re-read 0.5 min, resize 4 s
(no blocks above the cut), second compact 2.7 min, restart and checks 16 s.
The forced restore wrote 25 GiB back to an SMR HDD in 5.2 min (~86 MB/s);
budget the main backup by that write rate. The same run caught two status
writer bugs (`Move-Item -Force` racing readers, `$null` as the `File.Replace`
backup path) that a downtime would have hit blind.

### Critical backup

[`scripts/dev/wsl-critical-backup.sh`](../scripts/dev/wsl-critical-backup.sh)
saves what a fresh distro plus `git clone` cannot bring back, so a cap shrink
can skip the full vhdx copy and stale work can be discarded: per checkout,
commits no remote has (bundle), stashes and uncommitted changes (binary
patches), untracked files, and git-ignored entries outside the slim allowlist
up to `WEZDECK_CRITICAL_IGNORED_MAX_MB` (bigger ones are listed as skipped);
plus agent, shell and git config and state under `$HOME`, and
`WEZDECK_CRITICAL_EXTRA_PATHS`. Dry run by default; `--apply` writes under
`WEZDECK_CRITICAL_BACKUP_DIR`, hashes and reads back every archive, and
indexes it (`INDEX.tsv`, `LATEST`). `--list <path>` finds an item in any
backup and prints its restore command. Test:
`tests/dev/test_wsl_critical_backup.sh` (backup, find, restore).

### Guest slimming

[`scripts/dev/wsl-disk-slim.sh`](../scripts/dev/wsl-disk-slim.sh) is the
repeatable cleanup before a backup or compaction. It is a dry run unless
`--apply` is passed, and logs one `category=disk` summary row to `runtime.log`
(sizes and thresholds only, no paths or repository names). Where checkouts
live and how long "idle" is are machine-local: `WEZDECK_SLIM_REPO_ROOTS`,
`WEZDECK_SLIM_DEPS_DAYS` and `WEZDECK_SLIM_STALE_DAYS` come from the
environment or `wezterm-x/local/shared.env`, and linked worktrees are found
under each root's `.worktrees/<repo>/`. Without roots, the two checkout steps
below are skipped.

- **deps** (first): in checkouts idle beyond the deps threshold (default 14
  days), it removes git-ignored directories named on an allowlist
  (`node_modules`, `.next`, `.turbo`, `dist`, `coverage`, …). Other ignored
  files (`.env*`, `wezterm-x/local/`, data) stay, and a tree with any process
  cwd inside is skipped. Only single-link files count as freed: pnpm
  `node_modules` link into the store, and the prune that follows frees a
  package only when no remaining tree links it.
- **pnpm**: prunes every store version (`v3` = pnpm 8/9, `v10`, `v11`) with
  the matching pnpm; skipped while any `pnpm install/add/update` runs.
- **caches**: Go/pnpm/npm/node caches and older ms-playwright revisions.
- **sessions**: Codex and Grok transcripts older than `--session-days`
  (default 30), unless the session ID is still in `agent-session-pins.json`;
  Claude prunes its own through `cleanupPeriodDays`.
- **worktrees**: linked worktrees idle beyond the stale threshold (default 90
  days) with a clean tree and no commit missing from every remote are listed,
  and removed only with `--reclaim-stale` (`worktree-task reclaim
  --keep-branch`). Primary checkouts are never removed.

Slimming does not shrink a backup much by itself: a compacted vhdx still
carries blocks ext4 only partly uses, which is what [the cap](#shrink-the-virtual-cap)
and an export/import address. Test: `tests/dev/test_wsl_disk_slim.sh`
(sandboxed HOME and `shared.env`).

### Why the vhdx keeps growing after cleanup

Measured 2026-12-01; until the cap below is in place, slimming slows growth but
does not stop it:

- **Freed blocks are reused.** Writing 1 GiB, deleting it with `discard` on,
  and writing another 1 GiB grew the vhdx once (+1088 MiB, then +0).
  `discard` is not the problem.
- **ext4 spreads data over the whole virtual size.** `filefrag -v` showed live
  files from 0 to 821G on the 1 TB virtual disk while the vhdx was 315G.
  Writes into a block group that has never been touched add new VHDX blocks.
  From 2026-11-30 to 12-01, guest usage grew by 16.1G and the vhdx by 16.2G
  despite about 90G of `gap`.
- **The fix is a virtual-size cap below the host volume.** WSL's
  `--manage <distro> --resize <smaller>` shrinks in the current source:
  `e2fsck -f -y`, `resize2fs <dev> <size>K`, then a VHDX resize with
  `RESIZE_VIRTUAL_DISK_FLAG_ALLOW_UNSAFE_VIRTUAL_SIZE`
  ([`LxssUserSession.cpp`](https://github.com/microsoft/WSL/blob/master/src/windows/service/exe/LxssUserSession.cpp),
  [`init/main.cpp`](https://github.com/microsoft/WSL/blob/master/src/linux/init/main.cpp)).
  The public docs only describe growth. `resize2fs` has to move every block
  above the target size, so copy a compacted vhdx to another volume first.
  WSL 3.0.5 ships the shrink path. The [lab](#lab-distro) verified it on
  2026-12-02, including moving data off the cut region.

### The guard

Because **neither side's `df` can answer "how much more can I write"**. The
guest reports the vhdx's *virtual* capacity — 1 TB by default, on a 256G
partition, which overstated real headroom 5.7× on this host. The host reports
only what the vhdx has not claimed yet, ignoring all the reusable space already
inside it. [`wsl-disk-guard.sh`](../scripts/runtime/wsl-disk-guard.sh) publishes
both sides of the truth:

```
headroom = host avail + gap - reserve
```

`avail` is room for the file to grow; `gap` is room inside the file that the
guest *can* reuse in place, without the host number moving at all. Observed
once: guest usage climbed 94G → 102G in an hour while `ext4.vhdx` stayed at
exactly 228.4G. Do not rely on it: ext4 also allocates into never-touched
regions of the 1 TB virtual disk, so the vhdx can grow while `gap` is large
(see [why the vhdx keeps growing](#why-the-vhdx-keeps-growing-after-cleanup)).

`reserve` (`WEZTERM_DISK_RESERVE_GB`, default 5) is host space withheld from
WSL headroom accounting. Set it to 0 on a volume nothing else uses.

**Alerting is a dual gate** (take the worse level):

| Gate | Default | Catches |
|---|---|---|
| headroom % of budget | warn &lt;10%, crit &lt;5% | WSL write budget running out |
| host avail absolute | warn &lt;10G, crit ≤5G | NTFS volume about to dry |

Gate 2 exists because a large gap can keep headroom looking healthy while the
host volume has only megabytes left — **2026-07-25** (331 MB free) and
**2026-10-09** (~dozen MB free, Kernel-Power 41) both slipped past a
headroom-only classifier. `gap` still does not escalate on its own: on a
dedicated WSL disk it is the distro's own reserve, not waste. Compaction
converts gap into avail; it does not create headroom.

| Piece | Where |
|---|---|
| Sampler | `scripts/runtime/wsl-disk-guard.sh sample` / `status` / `history` |
| Timer | `wezterm-disk-guard.timer` — user unit, 1 min after start then every 5 min |
| Badge | `wezterm-x/plugins/disk-guard/lua/badge.lua`, right-status after `◆ SessionBridge·N` (SessionBridge itself is absent while the watch poller is idle) |
| History | `state/disk-guard/history.ndjson` (WSL) + `history-system.ndjson` — last 2016 samples each (~7d at 5 min) |
| Escalation popup | `reminder.sh`, the same wrapper cron reminders use |

```bash
./scripts/dev/install-wsl-disk-guard.sh            # install + enable + prime
./scripts/dev/install-wsl-disk-guard.sh --check    # no writes
scripts/runtime/wsl-disk-guard.sh status           # measurement + reclaim recipe
scripts/runtime/wsl-disk-guard.sh history          # ASCII sparklines (~7d)
scripts/runtime/wsl-disk-guard.sh history --days 2 # shorter window
```

Two volumes are sampled on each tick:

| Role | Default mount | Gates |
|---|---|---|
| WSL | wherever `ext4.vhdx` lives (often `/mnt/d`) | headroom % **and** absolute avail |
| System | `/mnt/c` when `/mnt/c/Windows` exists | absolute avail only |

Set `WEZTERM_DISK_SYSTEM_VOLUME=''` in `shared.env` to disable the system
channel. When the system mount equals the WSL mount (vhdx on `C:`), the
system channel is skipped — the dual gate already covers that disk.

**Badges are absent while healthy.** Presence in the bar *is* the signal.
The Web console's 主机 › 资源 chart shows the current value and the
warning/critical ticks from this guard. WSL has separate scales for host
volume free GiB and writable headroom %, because either gate can escalate.
All bars fill left to right as used capacity rises: C: and D: use the host
volume's used fraction, while the WSL budget bar uses `100 - headroom_pct`.
The tick labels retain the guard's original remaining-space conditions.
Each hot volume renders its own drive letter. The number is `badge_bytes`:
host avail when that gate binds, otherwise (WSL) headroom — so a dry volume
cannot display a reassuring tens of GiB borrowed from gap.

```
(absent)     every watched volume healthy
WslDisk·22G     WSL volume warn (amber)
SystemDisk·8G   system volume warn (amber) — same avail thresholds
SystemDisk·2G WslDisk·11G  both hot (each keeps its own level colour)
WslDisk·?       the sampler was publishing and went stale
```

The two `?` cases are deliberately different. A sampler that *was* publishing
and went stale renders `WslDisk·?`, because a dead monitor is itself the thing that
needs attention. A machine that never published at all renders nothing, so a
clone without the guard installed shows a clean bar rather than a permanent
question mark.

To see the numbers when the badge is not showing anything, run
`wsl-disk-guard.sh status`. For the change curve (what filled the disk, and
when), run `wsl-disk-guard.sh history` — it downsamples the NDJSON rings into
ASCII sparklines with first/last/min/max. After a crash, read the history
files next to `status.json` — the live status file is overwritten on the
next sample.

Alerting fires **on escalation only**, plus a cooldown-gated repeat while still
`crit` (`WEZTERM_DISK_ALERT_COOLDOWN`, default 6h). WSL and system volumes
alert independently (separate titles: `WSL 磁盘…` / `系统盘…`). Improvements
never pop. Rules are pinned in
[`tests/hook-units/test_wsl_disk_guard.sh`](../tests/hook-units/test_wsl_disk_guard.sh),
including the tiny-avail + large-gap → crit case and the system-volume warn
path.

**Reclaim on WSL 3.0.1+:** prefer `wsl --manage <Distro> --compact` after
`fstrim` (force-terminates the distro, discard, then CompactVirtualDisk).
`Optimize-VHD` remains the fallback. Do **not** rely on `sparseVhd=true` in
`.wslconfig` for an existing distro — that knob only affects newly created
VHDs; this host's `ext4.vhdx` was confirmed non-sparse under 3.0.1. Sparse
re-enablement as experimental is a 3.0.2 topic and still trades away the
reliable manual compact path (see [Do not enable sparse VHD](#do-not-enable-sparse-vhd)).

#### Configuration

Which volume to watch and how much to withhold are per-machine, so they live
in `wezterm-x/local/shared.env` (template in `local.example/`) rather than in
an env var you have to remember to export:

```sh
WEZTERM_DISK_VOLUME=''              # empty = follow wherever ext4.vhdx lives
WEZTERM_DISK_SYSTEM_VOLUME='/mnt/c' # empty = disable; unset = auto /mnt/c
WEZTERM_DISK_RESERVE_GB='5'         # host space withheld from WSL headroom
```

Leave `WEZTERM_DISK_VOLUME` empty unless the vhdx and the volume you care
about are genuinely different things — following the vhdx means a relocated
disk does not silently leave the guard watching the wrong drive. When they
*do* differ, the gap stops counting toward headroom: free space inside a vhdx
on some other disk contributes nothing to the watched disk's budget. `status`
says so explicitly rather than quietly dropping it.

Precedence is **explicit env > shared.env > built-in default**. That ordering
needs care in the script, because `runtime_env_load_shell` is `set -a` plus
`source` and would otherwise clobber a caller's exported value — the sampler
captures the explicit env before loading the file and reapplies it after.

Remaining knobs, env-only: `WEZTERM_DISK_WARN_PCT` (10),
`WEZTERM_DISK_CRIT_PCT` (5), `WEZTERM_DISK_AVAIL_WARN_GB` (10),
`WEZTERM_DISK_AVAIL_CRIT_GB` (5; `0` disables that gate; shared by WSL gate 2
and the system volume), `WEZTERM_DISK_HISTORY_MAX` (2016 ≈ 7d),
`WEZTERM_DISK_ALERT` (1), `WEZTERM_DISK_ALERT_COOLDOWN` (21600),
`WEZTERM_DISK_VHDX`, `WEZTERM_DISK_STATUS_FILE`,
`WEZTERM_DISK_REMINDER_BIN` (test seam).

**A systemd user unit has no Windows interop at all** — no `/mnt/c` on `PATH`,
no `WSL_INTEROP`, no `WSL_DISTRO_NAME`. Verified with `systemd-run --user`. So
the authoritative vhdx lookup (the `Lxss` registry `BasePath`) is impossible
from the timer, and the path cache next to the status file is a *requirement*,
not an optimization. Likewise the 24 h `windows-paths.env` cache that locates
the status file: without interop an expired copy is still used (until 2026-12-04
the timer then wrote a guest-local file and the Web showed 资源监测已中断);
the journal notes `windows paths from expired cache` / `… unresolved`. Two more
consequences are built in:

- **The installer primes the cache from the calling shell before enabling the
  timer.** Enabling first means the timer's first tick beats the cache and
  publishes a `level:"unknown"` sample — observed exactly once during
  development, which is how this was found.
- **A cold cache falls back to globbing the drvfs mounts**, which still works
  without interop. It disambiguates by dropping Docker Desktop's disks,
  dropping candidates smaller than current guest usage (a live distro's vhdx is
  at least its own contents), then taking the most recently written. Note the
  glob must reach `…/AppData/Local/Packages/<pkg>/LocalState/ext4.vhdx` —
  WSL's own default install location is deep enough that shallow patterns miss
  a store-installed distro entirely.

### System disk (C:) triage

When the `SystemDisk·…` badge appears (or `status` shows the system volume at warn/crit),
**do not** start with a recursive `du` on `/mnt/c` — drvfs makes that
multi-minute. Use the read-only helper, then walk the ranked recipe.

```bash
scripts/dev/host-disk-triage.sh              # df + known hotspots + recipe
scripts/runtime/wsl-disk-guard.sh status     # live levels (does not publish)
scripts/runtime/wsl-disk-guard.sh history --days 2
# After cleanup always:
scripts/runtime/wsl-disk-guard.sh sample     # publish — badge reads this file
```

#### Size ladder (what usually wins)

Measured 2026-11-10 on this host (`C:` 182G, was 8.6G free / 96%). After Tier A
cleanup: **88G free / 52%**. Re-run `host-disk-triage.sh` for current numbers —
paths below are the standing suspects, not a live snapshot.

| Tier | Path (under `C:\Users\<you>\` unless noted) | Typical | Notes |
|---|---|---|---|
| **A** | `AppData\Local\Temp\wsl-crashes\*.dmp` | tens of G | Guest core dumps (WSL pipes `core_pattern` to `/wsl-capture-crash`, so `ulimit -c 0` does not stop them). 2026-11-10: 9 files = 64G (Playwright/WebKit). 2026-12-08: 10 files = 39G — `node` heap-abort from `tsc`/builds in other repos (up to 16.7G each) plus `codex`. 2026-12-15: with `maxCrashDumpCount=2` already set, 2 files = 22G (`node` from `ai-video-collection` web builds, 11G each, an hour apart) still took `C:` to 8.9G free — the cap bounds the count, not the size. Safe to delete the `.dmp`s; keep the folder. Cap with `maxCrashDumpCount=1` (this host since 2026-12-15; was 2) under `[wsl2]` in `%USERPROFILE%\.wslconfig` (default 10; applies after the next WSL restart). To see what crashed, read `NT_PRPSINFO` (`pr_fname` / `pr_psargs`) from the ELF note instead of running `strings` over the whole file. Also check `kernel-panic-*.txt` before wiping if you are triaging a distro vanish ([cross-host](./development-environment-troubleshooting.md#fatal-machine-check-mce--reference-2026-09-23)). |
| **A** | `AppData\Local\Temp\<GUID>\swap.vhdx` | ~4–10G | Orphan temp VHD left after a failed/old WSL session (2026-12-15: 10G). The live one is the folder written after the current boot (`uptime -s`); Windows locks it, so only older ones delete. Delete the whole GUID folder when it is only that file. |
| **A** | `AppData\Local\Google\Chrome\User Data\Default\Service Worker\CacheStorage` | ~5G | Rebuilt on next visit. |
| **A** | `Downloads\` confirmed junk (deploy tars, duplicate APKs) | varies | Confirm before delete. |
| **B** | `AppData\Roaming\LarkShell\aha\users` | ~8G | Prefer Feishu/Lark in-app clear-cache; do not hand-delete while Lark is running. |
| **B** | `AppData\Local\Google\Chrome\…\Cache` / `Code Cache` | ~1G | `chrome://settings/clearBrowserData`. |
| **B** | `vscode-remote-wsl\stable\<hash>\` | ~8G total | Keep the newest 1–2 server hashes; drop the rest. |
| **C** | `C:\Windows\WinSxS` | ~18G | Disk Cleanup → system files, or elevated `DISM /Online /Cleanup-Image /StartComponentCleanup`. **Never** `rm` WinSxS. |
| **C** | `C:\Windows\SoftwareDistribution\Download` | small–G | Same Disk Cleanup path. |

`AppData\Local` as a whole is usually the bulk of `Users\<you>` (here ~90G of
~124G). If triage shows a new name above 1G that is not in the table, add it
here in the same edit that cleans it — the table is the standing memory.

#### Tier A cleanup (WSL-side paths)

Replace `<you>` with the Windows profile name (`host-disk-triage.sh` prints it).
Confirm each target with `du -sh` / `ls` before `rm`.

```bash
U=/mnt/c/Users/<you>
# Crash dumps only (keep the directory for future kernel-panic txts)
rm -f "$U/AppData/Local/Temp/wsl-crashes/"*.dmp
# Orphan GUID temp (example — verify contents first)
# rm -rf "$U/AppData/Local/Temp/<GUID>"
# Chrome SW cache
rm -rf "$U/AppData/Local/Google/Chrome/User Data/Default/Service Worker/CacheStorage"
mkdir -p "$U/AppData/Local/Google/Chrome/User Data/Default/Service Worker/CacheStorage"
```

**Hard rule after any reclaim:** run `sample` immediately. `status` only
measures in-process and **does not** rewrite `status.json`, so the WezTerm
`SystemDisk·…` / `WslDisk·…` badge keeps the previous warn/crit until the 5‑min timer fires
(or until you sample). 2026-11-10 cleanup freed ~79G but left the bar lit until
the next tick for exactly this reason.

```bash
scripts/runtime/wsl-disk-guard.sh sample   # publish — required for the badge
df -h /mnt/c
scripts/runtime/wsl-disk-guard.sh status   # human-readable check (optional)
```

### OEM preinstalls on the same volume

Worth an audit pass when the **WSL** host volume (`D:` here) is tight — on this
machine `D:\Program Files\Tencent\Androws` held 22 GiB. Despite the
`WeChatAppEx.exe` process it spawns, it is **not** a WeChat component:
`HKLM:\SOFTWARE\Tencent\Androws` → `InstallSource` records
`"display_name":"腾讯应用宝"`, `"oem_preinstall":1`, `"co_source_id":"microsoft"`
— a vendor-bundled Android emulator whose preinstall target is Douyin, carrying
its own `WmpfRuntime` mini-program runtime. No WeChat installation exists on
this host at all. Read the `InstallSource` JSON before attributing a Tencent
directory to whatever app you assume put it there.

Its `Image/` directory keeps **every** version it has ever updated through
(8 × ~1.8 GiB here, oldest six months back) while only the newest is live; the
stale ones are safe to delete on their own. Full removal goes through
`Application\<version>\Uninstall.exe`, then check for `D:\AndrowsData`, the
`AndrowsSvr` service, and the `HKLM`/`HKCU` `SOFTWARE\Tencent\Androws` keys.

