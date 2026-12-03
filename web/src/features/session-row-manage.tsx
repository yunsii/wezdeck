// The session row's manage menu items (right-click / long-press / the
// ContextMenu key): tags and reorder. Pinning was removed on 2026-12-03 —
// the three views (收件箱 / 进行中 / 全部) took over what pins were for.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { Tags } from 'lucide-react'
import type { KeyboardEvent } from 'react'

import type { SessionCard } from './session-card'
import { ReorderMenuItem } from './session-reorder'
import { useOpenSessionTags } from './session-tags-editor'

export function openSessionRowMenu(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
    return
  event.preventDefault()
  const row = event.currentTarget
  const { left, bottom } = row.getBoundingClientRect()
  row.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: left + 12,
      clientY: bottom,
    }),
  )
}

export function SessionTagsMenuItem({
  row,
  className,
}: {
  row: SessionCard
  className: string
}) {
  const { t } = useLingui()
  const open = useOpenSessionTags()
  return (
    <ContextMenu.Item
      className={className}
      data-testid="session-row-tags"
      onClick={() => open(row)}
    >
      <Tags size={14} aria-hidden />
      {t`Manage tags`}
    </ContextMenu.Item>
  )
}

export function SessionRowManageItems({
  row,
  className,
}: {
  row: SessionCard
  className: string
}) {
  return (
    <>
      <SessionTagsMenuItem row={row} className={className} />
      <ReorderMenuItem
        repoKey={row.repo_root || row.repo || row.cwd || row.id}
        className={className}
      />
    </>
  )
}
