import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useRef } from 'react'
import { ExternalLink, FolderGit2, Plus, TriangleAlert } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { jumpToSection, useSectionTitle } from '#/components/deck/section-strip'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { useDeviceState } from './device-state'
import { requestNewSession } from './session-new'
import type { RepoLinksTarget } from './repo-links'
import type { RepoCapacity } from './repo-links-model'
import { REPO_SECTION_BAR } from './session-row-geometry'

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-control px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

export function RepoSectionHeader({
  label,
  repoRoot,
  fallbackCwd,
  capacity,
  onOpen,
}: {
  label: string
  repoRoot?: string
  fallbackCwd?: string
  /** worktrees near the host limit: warn here, explain in the sheet */
  capacity?: RepoCapacity
  onOpen: (target: RepoLinksTarget) => void
}) {
  const { t } = useLingui()
  const device = useDeviceState()
  const canOpen = Boolean(repoRoot || fallbackCwd)
  const count = capacity?.count ?? 0
  const limit = capacity?.limit ?? 0
  const openLinks = () => {
    trace('repo-links', {
      open: true,
      via: 'list',
      repo: label,
      ...(capacity ? { capacity: capacity.level } : {}),
    })
    onOpen({
      label,
      repo: repoRoot,
      cwd: repoRoot ? undefined : fallbackCwd,
      capacity,
    })
  }
  const head = useRef<HTMLHeadingElement>(null)
  // a tap brings the repository's section to the top (like any section
  // title); the quick action is the ＋ on the right (a new session here);
  // the rest — links, 新会话 — is the menu: a long press on a phone, a right
  // click on a desk (docs/web-ux.md "Context menus"). Tapping used to open
  // the links (2026-12-04: dropped, the menu holds them)
  const jump = () => {
    if (head.current) jumpToSection(head.current)
  }
  const newHere =
    repoRoot && device.state === 'approved'
      ? () => {
          trace('session-new', { action: 'repo-icon', repo: label })
          requestNewSession(undefined, repoRoot)
        }
      : undefined
  const look = cn(REPO_SECTION_BAR, 'text-meta font-medium text-brand-label')
  const face = (pinned: boolean, onTap: () => void) =>
    canOpen ? (
      <ContextMenu.Root>
        <ContextMenu.Trigger
          render={
            <div
              title={
                capacity
                  ? capacity.level === 'full'
                    ? t`Worktrees full: ${count} / ${limit}`
                    : t`Worktrees nearly full: ${count} / ${limit}`
                  : label
              }
              className="flex h-7 w-full min-w-0 items-center gap-1"
            />
          }
        >
          <Button
            variant="plain"
            size="none"
            type="button"
            data-testid={pinned ? undefined : 'repo-title'}
            onClick={onTap}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control text-left text-meta font-medium text-brand-label transition-colors hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
          >
            <FolderGit2 size={13} aria-hidden className="shrink-0" />
            <span className="min-w-0 truncate">{label}</span>
            {capacity ? (
              <span
                data-testid={pinned ? undefined : 'repo-capacity-badge'}
                data-level={capacity.level}
                className={cn(
                  'flex shrink-0 items-center gap-1 tabular-nums',
                  capacity.level === 'full'
                    ? 'text-status-error'
                    : 'text-status-waiting',
                )}
              >
                <TriangleAlert size={12} aria-hidden />
                {capacity.count}/{capacity.limit}
              </span>
            ) : null}
          </Button>
          {/* the quick action sits on the right as an icon: a new session
              in this repository (the rest is in the long-press menu) */}
          {newHere ? (
            <Button
              variant="plain"
              size="none"
              type="button"
              aria-label={t`New session in ${label}`}
              title={t`New session in ${label}`}
              data-testid={pinned ? undefined : 'repo-new-session'}
              onClick={newHere}
              className="-mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-control text-brand-label transition-colors hover:bg-brand-soft hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
            >
              <Plus size={15} aria-hidden />
            </Button>
          ) : null}
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-[60]">
            <ContextMenu.Popup
              data-deck
              data-testid="repo-context-menu"
              className="motion-pop min-w-44 rounded-card border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
            >
              {repoRoot && device.state === 'approved' ? (
                <ContextMenu.Item
                  className={menuItemClass}
                  onClick={() => {
                    trace('session-new', { action: 'repo-menu', repo: label })
                    requestNewSession(undefined, repoRoot)
                  }}
                >
                  <Plus size={14} aria-hidden />
                  {t`New session`}
                </ContextMenu.Item>
              ) : null}
              <ContextMenu.Item
                data-testid="repo-menu-links"
                className={menuItemClass}
                onClick={openLinks}
              >
                <ExternalLink size={14} aria-hidden />
                {t`Repository links`}
              </ContextMenu.Item>
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    ) : (
      <Button
        variant="plain"
        size="none"
        type="button"
        onClick={onTap}
        className="flex h-7 w-full items-center gap-1.5 text-left"
      >
        <FolderGit2 size={13} aria-hidden className="shrink-0" />
        {label}
      </Button>
    )
  // pinned in the list's SectionStrip, with its menu and capacity (section-strip.tsx)
  const title = useSectionTitle({
    className: look,
    interactive: true,
    content: (_pinned, tap) => face(true, tap),
  })
  return (
    // One hairline at the seam (iOS bar / section header): the title has
    // only a bottom border — a top one stacked under the head's own line as
    // a 2 px seam. Its sticky below is only the fallback for a list without
    // a strip (交互调试's samples): the list's SectionStrip pins it.
    <h2
      {...title}
      ref={(el) => {
        head.current = el
        title.ref(el)
      }}
      className={cn(
        look,
        'section-heading sticky top-0 z-10 group-first/repo-section:max-md:-mt-px',
      )}
    >
      {face(false, jump)}
    </h2>
  )
}
