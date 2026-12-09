// The repository links sheet, opened from anywhere: the list has no
// repository sections any more (the repo is on each row's bottom line), so
// its two doors — the row menu's 仓库链接 and the global banner's worktree
// capacity warning — share one sheet mounted by the shell.
import { useLingui } from '@lingui/react/macro'
import { ArrowRight } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'

import { Button } from '#/components/ui/button'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { MountOnOpen } from '#/components/ui/sheet'
import { trace } from '#/lib/client-trace'
import type { SessionCard } from './console-sessions'
import { RepoLinksSheet } from './repo-links'
import type { RepoLinksTarget } from './repo-links'
import type { RepoCapacity } from './repo-links-model'
import { repoName } from './session-order'

type State = { open: boolean; target: RepoLinksTarget | null }

let state: State = { open: false, target: null }
const listeners = new Set<() => void>()
const set = (next: State) => {
  state = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function openRepoLinks(target: RepoLinksTarget, via: string) {
  trace('repo-links', {
    open: true,
    via,
    repo: target.label,
    ...(target.capacity ? { capacity: target.capacity.level } : {}),
  })
  set({ open: true, target })
}

/** the links target for a session's repository (row menu) */
export function repoLinksTargetOf(
  row: Pick<SessionCard, 'repo' | 'repo_label' | 'repo_root' | 'cwd'>,
  capacities?: Record<string, RepoCapacity>,
): RepoLinksTarget {
  return {
    label: repoName(row) || row.cwd.split('/').filter(Boolean).at(-1) || '',
    repo: row.repo_root || undefined,
    cwd: row.repo_root ? undefined : row.cwd,
    capacity: row.repo_root ? capacities?.[row.repo_root] : undefined,
  }
}

/** mounted once by the shell */
export function RepoLinksHost() {
  const current = useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  )
  return (
    <MountOnOpen open={current.open}>
      <RepoLinksSheet
        open={current.open}
        onOpenChange={(open) => set({ ...state, open })}
        target={current.target}
      />
    </MountOnOpen>
  )
}

export type CapacityWarning = {
  target: RepoLinksTarget
  capacity: RepoCapacity
}

/** the fullest repository near its worktree limit, if any */
export function capacityWarning(
  rows: ReadonlyArray<SessionCard>,
  capacities?: Record<string, RepoCapacity>,
): CapacityWarning | null {
  let worst: CapacityWarning | null = null
  for (const [root, capacity] of Object.entries(capacities ?? {})) {
    const row = rows.find((item) => item.repo_root === root)
    const target = row
      ? repoLinksTargetOf(row, capacities)
      : {
          label: root.split('/').filter(Boolean).at(-1) ?? root,
          repo: root,
          capacity,
        }
    const rank = (c: RepoCapacity) =>
      (c.level === 'full' ? 2 : 1) + c.count / Math.max(c.limit, 1)
    if (!worst || rank(capacity) > rank(worst.capacity))
      worst = { target, capacity }
  }
  return worst
}

/** the global banner's line for a repository near its worktree limit */
export function RepoCapacityNotice({ warning }: { warning: CapacityWarning }) {
  const { t } = useLingui()
  const { target, capacity } = warning
  const label = target.label
  const count = capacity.count
  const limit = capacity.limit
  const full = capacity.level === 'full'
  const signature = `${label}:${capacity.level}`
  const last = useRef('')
  useEffect(() => {
    if (last.current === signature) return
    last.current = signature
    trace('repo-capacity', { repo: label, level: capacity.level, count, limit })
  }, [signature, label, capacity.level, count, limit])
  return (
    <div
      role="region"
      aria-label={t`Worktree capacity`}
      data-testid="global-capacity-alert"
      data-level={capacity.level}
      className="deck-notice deck-notice-banner"
    >
      <NoticeIcon tone={full ? 'error' : 'warning'} />
      <span className="min-w-0 flex-1 truncate">
        {full
          ? t`${label}: worktrees full (${count}/${limit})`
          : t`${label}: worktrees nearly full (${count}/${limit})`}
      </span>
      <Button
        variant="plain"
        size="none"
        type="button"
        onClick={() => openRepoLinks(target, 'banner')}
        className="inline-flex min-h-10 shrink-0 items-center justify-center font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand-running"
      >
        <span className="deck-notice-action inline-flex items-center gap-1 px-2 py-1">
          {t`View details`}
          <ArrowRight size={14} aria-hidden />
        </span>
      </Button>
    </div>
  )
}
