// The 会话 list's one session row: a session on its own (session-chat-row) and
// a group's member (session-chat-group) both render this. The members had a
// copy of it, which missed what the row learned later (2026-12-16: it still
// spelled out 运行中 beside the dot); a member differs by its indent and a
// smaller avatar only.
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'

import { useRecentSession } from '#/features/session-cycle'
import { useLocale } from '#/lib/locale-context'
import { recordVisit } from '#/lib/session-visits'
import { visibleDraft } from '#/lib/use-draft'
import { cn } from '#/lib/utils'
import { agentLabel } from './agent-avatar'
import { useUnavailableProfile } from './agent-profiles'
import { prefetchSession } from './console-sessions'
import type { SessionCard } from './console-sessions'
import { RowPreview } from './session-chat-badges'
import type { SessionChat } from './session-chats'
import { chatTone, rowRepoLabel } from './session-chats'
import { useSessionDeletePending } from './session-delete-state'
import { requestNewSession } from './session-new'
import { useMarkOpening } from './session-recent'
import {
  CHAT_ROW_AVATAR,
  CHAT_ROW_BOX,
  MEMBER_ROW_AVATAR,
  MEMBER_ROW_BOX,
} from './session-row-geometry'
import { RowLeadAvatar } from './session-row-lead'
import { openSessionRowMenu } from './session-row-manage'
import { useArmRowMenu } from './session-row-menu'
import { SessionSelection } from './session-row-motion'
import { SessionTagsSlot, sessionRowTracks } from './session-tags-editor'
import { PlacedMark } from './placed-mark'
import { writePlacement } from './session-placement'
import type { ViewChat } from './session-view-groups'

export function SessionRow({
  chat,
  session,
  member = false,
  selected,
  replace,
  preview,
  timeLabel,
  place,
  unread,
  onEditGroupName,
}: {
  chat: SessionChat | ViewChat
  session: SessionCard
  /** one of a group's sessions: indented under the group's header */
  member?: boolean
  selected: boolean
  replace: boolean
  preview: string
  timeLabel: string
  /** the bottom line's repository / workstation */
  place: string
  unread: boolean
  onEditGroupName?: () => void
}) {
  const recent = useRecentSession()
  const markOpening = useMarkOpening()
  const { locale } = useLocale()
  const client = useQueryClient()
  const tone = chatTone(session)
  const unavailable = useUnavailableProfile(session.agent_profile)
  const warm = () => prefetchSession(client, session.id)
  const deleting = useSessionDeletePending(session.id)
  const { menuOpen, armProps } = useArmRowMenu(() => ({
    session,
    selected,
    kind: member ? 'session' : 'chat',
    startSibling: () =>
      requestNewSession({
        // a split group spans repositories: the new one joins this session's
        repo: (member && session.repo_root) || chat.repoKey,
        anchor: session.id,
        group: chat.purpose || chat.title,
      }),
    onEditGroupName,
    onUnplace:
      'placed' in chat && chat.placed
        ? () => void writePlacement(client, chat, null, { input: 'menu' })
        : undefined,
  }))
  return (
    <div hidden={deleting}>
      <div
        data-testid={member ? 'session-row-menu' : 'chat-row-menu'}
        data-popup-open={menuOpen ? '' : undefined}
        {...armProps}
        className={cn(
          'group/row relative block w-full select-none outline-none [-webkit-touch-callout:none]',
          'data-[popup-open]:bg-brand-soft',
        )}
      >
        <Link
          to="/{-$locale}/console/sessions/$id"
          params={{
            locale: locale === 'en' ? undefined : locale,
            id: session.id,
          }}
          data-session={session.id}
          data-chat={chat.key}
          replace={replace}
          aria-current={selected ? 'page' : undefined}
          data-recent={recent === session.id ? true : undefined}
          onClick={(event) => {
            recordVisit(chat.key)
            markOpening(event, session.id, replace)
          }}
          onPointerEnter={warm}
          onPointerDown={warm}
          onFocus={warm}
          onKeyDown={openSessionRowMenu}
          className={cn('list-row', member ? MEMBER_ROW_BOX : CHAT_ROW_BOX)}
          // the open row of the split tints itself, switching at once like
          // a phone's just-returned row (docs/web-motion.md)
          data-selected={selected ? '' : undefined}
        >
          <SessionSelection active={!selected && recent === session.id} />
          <RowLeadAvatar
            session={session}
            repo={member ? rowRepoLabel(session) : chat.repoLabel}
            size={member ? MEMBER_ROW_AVATAR : CHAT_ROW_AVATAR}
            tone={tone}
            unavailable={unavailable ? (unavailable.note ?? '') : undefined}
          />
          <span
            className={cn(
              'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5',
              sessionRowTracks(
                session.tags,
                session.upgrade,
                session.inbox,
                place,
              ),
            )}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span
                data-testid="chat-title"
                className={cn(
                  'min-w-0 truncate text-body',
                  unread ? 'font-semibold' : 'font-medium',
                )}
              >
                {session.title?.trim() ||
                  agentLabel(session.agent, session.agent_profile)}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-meta text-brand-label tabular-nums">
                {member ? null : (
                  <PlacedMark placed={'placed' in chat && chat.placed} />
                )}
                {timeLabel}
              </span>
            </span>
            <span className="flex min-w-0 items-center justify-between gap-2 text-caption leading-5">
              <RowPreview
                tone={tone}
                text={preview}
                activity={session.activity}
                draft={Boolean(
                  visibleDraft(
                    session.id,
                    selected ? session.id : undefined,
                    session.draft ?? '',
                  ),
                )}
              />
            </span>
            <SessionTagsSlot
              tags={session.tags}
              upgrade={session.upgrade}
              inbox={session.inbox}
              place={place}
            />
          </span>
        </Link>
      </div>
    </div>
  )
}
