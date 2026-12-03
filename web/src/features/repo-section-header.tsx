import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { ExternalLink, FolderGit2, Plus, TriangleAlert } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { useDeviceState } from './device-state'
import { requestNewSession } from './session-new'
import type { RepoLinksTarget } from './repo-links'
import type { RepoCapacity } from './repo-links-model'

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
  return (
    // No `.section-cover` here: sections sit edge to edge, so its 8 px reach
    // painted over the previous repository's last row, and its stuck-state
    // jump (scroll-state lags a frame or more) flickered at each handoff.
    // One hairline at the seam (iOS bar / section header): the heading has
    // only a bottom border — a top one stacked under the list head's own
    // line as a 2 px seam from the second repository on, so each handoff
    // went 1 → 2 lines. On a phone it pins 1 px under the head, its line
    // covering the fractional-height rounding a 3.5× screen left as a gap.
    // The first heading rests 1 px up as well (-mt-px): resting at the head's
    // bottom, it rode the first pixel of every scroll and dropped back at the
    // top — a 1 px jitter.
    <h2 className="section-heading sticky top-[calc(var(--session-list-head,1px)-1px)] z-10 flex h-8 items-center border-b border-brand-edge bg-brand-deck px-3 text-meta font-medium text-brand-label group-first/repo-section:max-md:-mt-px md:top-0">
      {canOpen ? (
        <ContextMenu.Root>
          <ContextMenu.Trigger
            render={
              <Button
                variant="plain"
                size="none"
                type="button"
                data-testid="repo-links-button"
                data-repo-links={label}
                aria-haspopup="dialog"
                title={
                  capacity
                    ? capacity.level === 'full'
                      ? t`Worktrees full: ${count} / ${limit}`
                      : t`Worktrees nearly full: ${count} / ${limit}`
                    : t`Open repository links`
                }
                onClick={openLinks}
                className="group/repo flex h-7 w-full min-w-0 items-center gap-1.5 rounded-control text-left text-meta font-medium text-brand-label transition-colors hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
              >
                <FolderGit2 size={13} aria-hidden className="shrink-0" />
                <span className="min-w-0 truncate">{label}</span>
                {capacity ? (
                  <span
                    data-testid="repo-capacity-badge"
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
                <ExternalLink
                  size={12}
                  aria-hidden
                  className="ml-auto shrink-0 opacity-60 transition-opacity group-hover/repo:opacity-100"
                />
              </Button>
            }
          />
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
                <ContextMenu.Item className={menuItemClass} onClick={openLinks}>
                  <ExternalLink size={14} aria-hidden />
                  {t`Repository links`}
                </ContextMenu.Item>
              </ContextMenu.Popup>
            </ContextMenu.Positioner>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : (
        <span className="flex h-7 items-center gap-1.5">
          <FolderGit2 size={13} aria-hidden className="shrink-0" />
          {label}
        </span>
      )}
    </h2>
  )
}
