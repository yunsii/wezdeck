// Single-session workstation row in the unified Telegram-style flat IM list:
// 48 px brand avatar, title + optional named-workstation hint, clock time on
// line 1, draft + neutral preview + unread count on line 2, with swipe
// actions and desktop/long-press context menu.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckCheck, Hash, Pin, Plus, Trash2 } from 'lucide-react'

import { useLocale } from '#/lib/locale-context'
import { recordVisit } from '#/lib/session-visits'
import { visibleDraft } from '#/lib/use-draft'
import { useRecentSession } from '#/features/session-cycle'
import { cn } from '#/lib/utils'
import { AgentAvatar, agentLabel } from './agent-avatar'
import { useUnavailableProfile } from './agent-profiles'
import { DraftPill, UnreadBadge } from './session-chat-badges'
import { prefetchSession } from './console-sessions'
import { useCopySessionReference } from './copy-reference'
import { useDeviceState } from './device-state'
import type { SessionChat } from './session-chats'
import { chatTone } from './session-chats'
import { clearable, useClearSession } from './session-clear'
import { useDeleteSession } from './session-delete'
import { useSessionDeletePending } from './session-delete-state'
import { openSessionRowMenu, SessionRowManageItems } from './session-pin'
import { requestNewSession } from './session-new'
import { SwipeActions } from './session-row-swipe'
import { SessionTagsSlot, sessionRowTracks } from './session-tags-editor'
import { SessionSelection } from './session-row-motion'

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-lg px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

export function ChatRow({
  chat,
  selectedId,
  replace,
  preview,
  timeLabel,
  context,
  dimmed = false,
}: {
  chat: SessionChat
  selectedId?: string
  replace: boolean
  preview: string
  timeLabel: string
  /** a queue row's repo / worktree (the 全部 view shows it as headings) */
  context?: string
  /** handled since the queue was read: stays in place, dimmed */
  dimmed?: boolean
}) {
  const { t } = useLingui()
  const recent = useRecentSession()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const device = useDeviceState()
  const copyReference = useCopySessionReference()
  const { clear } = useClearSession()
  const client = useQueryClient()
  const row = chat.focus
  const tone = chatTone(row)
  const unavailable = useUnavailableProfile(row.agent_profile)
  const warm = () => prefetchSession(client, row.id)
  const selected = row.id === selectedId
  const canClear =
    device.state === 'approved' && clearable(row.status, row.waiting_kind)
  const { ask: deleteSession, confirmation } = useDeleteSession()
  const deleting = useSessionDeletePending(row.id)
  const canStart = device.state === 'approved' && Boolean(row.tmux_pane)
  const canArchive =
    device.state === 'approved' && (Boolean(row.tmux_pane) || row.transcript)
  return (
    <SwipeActions
      id={row.id}
      hidden={deleting}
      overlay={confirmation}
      left={{
        label: t`Copy reference`,
        className: 'bg-brand-soft text-brand-text',
        testId: 'chat-swipe-copy',
        onAction: () => copyReference(row.id),
      }}
      right={
        canClear
          ? {
              label: t`Mark read`,
              busyLabel: t`Clearing…`,
              className: 'bg-brand-done text-on-done',
              testId: 'chat-swipe-mark-read',
              onAction: () => clear(row.id),
            }
          : undefined
      }
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger
          data-testid="chat-row-menu"
          className={cn(
            'group/row relative block w-full select-none outline-none [-webkit-touch-callout:none]',
            'data-[popup-open]:bg-brand-soft',
          )}
        >
          <Link
            to="/{-$locale}/console/sessions/$id"
            params={{ locale: localeParam, id: row.id }}
            data-session={row.id}
            data-pinned={row.pinned_at ? true : undefined}
            data-chat={chat.key}
            replace={replace}
            aria-current={selected ? 'page' : undefined}
            data-recent={recent === row.id ? true : undefined}
            onClick={() => recordVisit(chat.key)}
            onPointerEnter={warm}
            onPointerDown={warm}
            onFocus={warm}
            onKeyDown={openSessionRowMenu}
            className={cn(
              'list-row flex h-18 items-center gap-3 px-3 py-0.5',
              (selected || recent === row.id) && 'row-selected',
              dimmed && 'opacity-55',
            )}
            data-handled={dimmed ? true : undefined}
          >
            <SessionSelection active={selected} />
            <AgentAvatar
              agent={row.agent}
              profile={row.agent_profile}
              size={48}
              tone={tone}
              unavailable={unavailable ? (unavailable.note ?? '') : undefined}
            />
            <span
              className={cn(
                'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5',
                sessionRowTracks(row.tags, row.upgrade),
              )}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span
                  data-testid="chat-title"
                  className={cn(
                    'min-w-0 truncate text-body',
                    chat.unread > 0 ? 'font-semibold' : 'font-medium',
                  )}
                >
                  {row.title?.trim() ||
                    agentLabel(row.agent, row.agent_profile)}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-meta text-brand-label tabular-nums">
                  {row.pinned_at ? (
                    <Pin size={12} aria-label={t`Pinned session`} />
                  ) : null}
                  {timeLabel}
                </span>
              </span>
              <span className="flex min-w-0 items-center justify-between gap-2 text-caption leading-5">
                <span className="flex min-w-0 items-center gap-1.5">
                  {visibleDraft(row.id, selectedId, row.draft ?? '') ? (
                    <DraftPill />
                  ) : null}
                  {context ? (
                    <span
                      data-testid="chat-context"
                      className="max-w-[45%] shrink-0 truncate text-brand-label"
                    >
                      {context} ·
                    </span>
                  ) : null}
                  <span
                    data-testid="chat-preview"
                    data-tone={tone}
                    className="min-w-0 truncate text-brand-muted"
                  >
                    {preview}
                  </span>
                </span>
                {chat.unread > 0 ? (
                  <UnreadBadge tone={tone} n={chat.unread} />
                ) : null}
              </span>
              <SessionTagsSlot tags={row.tags} upgrade={row.upgrade} />
            </span>
          </Link>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-[60]">
            <ContextMenu.Popup
              data-deck
              data-testid="chat-row-context-menu"
              className="motion-pop min-w-44 rounded-xl border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
            >
              <ContextMenu.Item
                data-testid="chat-row-copy-reference"
                onClick={() => void copyReference(row.id)}
                className={menuItemClass}
              >
                <Hash size={14} aria-hidden />
                {t`Copy reference`}
              </ContextMenu.Item>
              {device.state === 'approved' ? (
                <SessionRowManageItems row={row} className={menuItemClass} />
              ) : null}
              {canStart ? (
                <ContextMenu.Item
                  className={menuItemClass}
                  onClick={() =>
                    requestNewSession({
                      repo: chat.repoKey,
                      anchor: row.id,
                      group: chat.purpose || chat.title,
                    })
                  }
                >
                  <Plus size={14} aria-hidden />
                  {t`New session in this group`}
                </ContextMenu.Item>
              ) : null}
              {canArchive ? (
                <ContextMenu.Item
                  className={menuItemClass}
                  onClick={() => deleteSession(row, selected)}
                >
                  <Trash2 size={14} aria-hidden className="text-status-error" />
                  {t`Archive session`}
                </ContextMenu.Item>
              ) : null}
              {canClear ? (
                <ContextMenu.Item
                  data-testid="chat-row-mark-read"
                  onClick={() => void clear(row.id)}
                  className={menuItemClass}
                >
                  <CheckCheck size={14} aria-hidden />
                  {t`Mark read`}
                </ContextMenu.Item>
              ) : null}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </SwipeActions>
  )
}
