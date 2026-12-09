// Single-session workstation row in the unified Telegram-style flat IM list:
// 48 px brand avatar, title + clock time on line 1, draft + neutral preview +
// unread count on line 2, repo[/workstation] + tags on line 3, with swipe
// actions; its right-click / long-press menu is the list's (session-row-menu).
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'

import { useLocale } from '#/lib/locale-context'
import { recordVisit } from '#/lib/session-visits'
import { visibleDraft } from '#/lib/use-draft'
import { useRecentSession } from '#/features/session-cycle'
import { cn } from '#/lib/utils'
import { AgentAvatar, agentLabel } from './agent-avatar'
import { ActivityLine } from './session-activity-line'
import { useUnavailableProfile } from './agent-profiles'
import { DraftPill, UnreadBadge } from './session-chat-badges'
import { prefetchSession } from './console-sessions'
import type { SessionChat } from './session-chats'
import { chatPlace, chatTone } from './session-chats'
import { useSessionDeletePending } from './session-delete-state'
import { openSessionRowMenu } from './session-row-manage'
import { requestNewSession } from './session-new'
import { useArmRowMenu } from './session-row-menu'
import { SessionTagsSlot, sessionRowTracks } from './session-tags-editor'
import { SessionSelection } from './session-row-motion'
import { markOpening } from './session-recent'
import { CHAT_ROW_AVATAR, CHAT_ROW_BOX } from './session-row-geometry'

export function ChatRow({
  chat,
  selectedId,
  replace,
  preview,
  timeLabel,
}: {
  chat: SessionChat
  selectedId?: string
  replace: boolean
  preview: string
  timeLabel: string
}) {
  const recent = useRecentSession()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const client = useQueryClient()
  const row = chat.focus
  const tone = chatTone(row)
  const unavailable = useUnavailableProfile(row.agent_profile)
  const warm = () => prefetchSession(client, row.id)
  const selected = row.id === selectedId
  const deleting = useSessionDeletePending(row.id)
  const place = chatPlace(chat)
  const { menuOpen, armProps } = useArmRowMenu(() => ({
    session: row,
    selected,
    kind: 'chat',
    startSibling: () =>
      requestNewSession({
        repo: chat.repoKey,
        anchor: row.id,
        group: chat.purpose || chat.title,
      }),
  }))
  return (
    <div hidden={deleting}>
      <div
        data-testid="chat-row-menu"
        data-popup-open={menuOpen ? '' : undefined}
        {...armProps}
        className={cn(
          'group/row relative block w-full select-none outline-none [-webkit-touch-callout:none]',
          'data-[popup-open]:bg-brand-soft',
        )}
      >
        <Link
          to="/{-$locale}/console/sessions/$id"
          params={{ locale: localeParam, id: row.id }}
          data-session={row.id}
          data-chat={chat.key}
          replace={replace}
          aria-current={selected ? 'page' : undefined}
          data-recent={recent === row.id ? true : undefined}
          onClick={() => {
            recordVisit(chat.key)
            markOpening(row.id)
          }}
          onPointerEnter={warm}
          onPointerDown={warm}
          onFocus={warm}
          onKeyDown={openSessionRowMenu}
          className={cn('list-row', CHAT_ROW_BOX)}
          // the open row of the split: Telegram solid (docs/web-ux.md §3);
          // a phone's just-returned row only tints
          data-selected={selected ? '' : undefined}
        >
          <SessionSelection active={!selected && recent === row.id} />
          <AgentAvatar
            agent={row.agent}
            profile={row.agent_profile}
            size={CHAT_ROW_AVATAR}
            tone={tone}
            unavailable={unavailable ? (unavailable.note ?? '') : undefined}
          />
          <span
            className={cn(
              'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5',
              sessionRowTracks(row.tags, row.upgrade, row.inbox, place),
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
                {row.title?.trim() || agentLabel(row.agent, row.agent_profile)}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-meta text-brand-label tabular-nums">
                {timeLabel}
              </span>
            </span>
            <span className="flex min-w-0 items-center justify-between gap-2 text-caption leading-5">
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                {visibleDraft(row.id, selectedId, row.draft ?? '') ? (
                  <DraftPill />
                ) : null}
                {tone === 'running' ? (
                  <ActivityLine
                    testId="chat-preview"
                    tone={tone}
                    text={preview}
                    activity={row.activity}
                    className="text-brand-muted"
                  />
                ) : (
                  <span
                    data-testid="chat-preview"
                    data-tone={tone}
                    className="min-w-0 truncate text-brand-muted"
                  >
                    {preview}
                  </span>
                )}
              </span>
              {chat.unread > 0 ? (
                <UnreadBadge tone={tone} n={chat.unread} />
              ) : null}
            </span>
            <SessionTagsSlot
              tags={row.tags}
              upgrade={row.upgrade}
              inbox={row.inbox}
              place={place}
            />
          </span>
        </Link>
      </div>
    </div>
  )
}
