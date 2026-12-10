// A worktree's foldable chat row keeps each agent session directly reachable.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight, GitFork, Pencil, Plus } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { useDeviceState } from './device-state'
import { useLocale } from '#/lib/locale-context'
import { recordVisit } from '#/lib/session-visits'
import { visibleDraft } from '#/lib/use-draft'
import { useRecentSession } from '#/features/session-cycle'
import { cn } from '#/lib/utils'
import { AgentAvatar, agentLabel } from './agent-avatar'
import {
  DraftPill,
  SessionSubRowPreview,
  UnreadBadge,
  statusToneClass,
  useSubRowStatusLabel,
} from './session-chat-badges'
import { useUnavailableProfile } from './agent-profiles'
import {
  humanPrompt,
  needsAttention,
  prefetchSession,
} from './console-sessions'
import type { SessionCard } from './console-sessions'
import { useSessionDeletePending } from './session-delete-state'
import type { SessionChat } from './session-chats'
import { chatPlace, chatTone } from './session-chats'
import { useChatCollapsed } from './session-collapse'
import { openSessionRowMenu } from './session-row-manage'
import { requestNewSession } from './session-new'
import { hasEditableGroupName } from './session-order'
import { useGroupNameEditor } from './session-purpose'
import { useArmRowMenu } from './session-row-menu'
import { SessionTagsSlot, sessionRowTracks } from './session-tags-editor'
import { SessionSelection } from './session-row-motion'
import { markOpening } from './session-recent'
import { CHAT_ROW_AVATAR, CHAT_ROW_BOX } from './session-row-geometry'

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-control px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

function startSiblingSession(chat: SessionChat, session: SessionCard) {
  requestNewSession({
    repo: chat.repoKey,
    anchor: session.id,
    group: chat.purpose || chat.title,
  })
}

// The compact title follows the saved draft, not selection, so opening the row
// cannot change its content layout while other rows stay put.
function SessionSubRow({
  chat,
  session,
  selected,
  replace,
  timeLabel,
  onEditGroupName,
}: {
  chat: SessionChat
  session: SessionCard
  selected: boolean
  replace: boolean
  timeLabel: string
  onEditGroupName?: () => void
}) {
  const { t } = useLingui()
  const recent = useRecentSession()
  const { locale } = useLocale()
  const client = useQueryClient()
  const unavailable = useUnavailableProfile(session.agent_profile)
  const tone = chatTone(session)
  const title = session.title?.trim()
  const prompt =
    (tone === 'done' || tone === 'error' || tone === 'idle'
      ? session.last_reply
      : tone === 'running'
        ? session.activity?.text
        : '') || humanPrompt(session.last_prompt).trim()
  const rawDraft = session.draft?.trim() ?? ''
  const draft = visibleDraft(
    session.id,
    selected ? session.id : undefined,
    rawDraft,
  )
  const compact =
    tone === 'idle' && !(title || prompt || rawDraft || session.restart_pending)
  // the avatar's dot says the state: the word only stands in for an empty
  // line, or says a restart the dot cannot show
  const stateWord = useSubRowStatusLabel(session, tone)
  const statusLabel = !prompt || session.restart_pending ? stateWord : ''
  const warm = () => prefetchSession(client, session.id)
  const deleting = useSessionDeletePending(session.id)
  const { menuOpen, armProps } = useArmRowMenu(() => ({
    session,
    selected,
    kind: 'session',
    startSibling: () => startSiblingSession(chat, session),
    onEditGroupName,
  }))
  return (
    <div hidden={deleting}>
      <div
        data-testid="session-row-menu"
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
          onClick={() => {
            recordVisit(chat.key)
            markOpening(session.id)
          }}
          onPointerEnter={warm}
          onPointerDown={warm}
          onFocus={warm}
          onKeyDown={openSessionRowMenu}
          className={cn(
            'list-row flex h-18 items-center gap-3 pr-3 pl-7 py-0.5',
          )}
          // the open row of the split: Telegram solid (docs/web-ux.md §3);
          // a phone's just-returned row only tints
          data-selected={selected ? '' : undefined}
        >
          <SessionSelection active={!selected && recent === session.id} />
          <AgentAvatar
            agent={session.agent}
            profile={session.agent_profile}
            size={40}
            tone={tone}
            unavailable={unavailable ? (unavailable.note ?? '') : undefined}
          />
          <span
            className={cn(
              'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5',
              sessionRowTracks(session.tags, session.upgrade, session.inbox),
            )}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span
                data-testid="chat-title"
                className={cn(
                  'min-w-0 truncate text-body',
                  compact
                    ? 'text-brand-muted'
                    : needsAttention(session)
                      ? 'font-semibold'
                      : 'font-medium',
                )}
              >
                {compact
                  ? `${agentLabel(session.agent, session.agent_profile)} · ${t`New session`}`
                  : title || agentLabel(session.agent, session.agent_profile)}
              </span>
              {compact ? null : (
                <span className="shrink-0 text-meta text-brand-label tabular-nums">
                  {timeLabel}
                </span>
              )}
            </span>
            <SessionSubRowPreview
              tone={tone}
              statusLabel={statusLabel}
              draft={draft}
              prompt={prompt}
              activity={session.activity}
              unread={needsAttention(session)}
            />
            <SessionTagsSlot
              tags={session.tags}
              upgrade={session.upgrade}
              inbox={session.inbox}
            />
          </span>
        </Link>
      </div>
    </div>
  )
}

export function ChatGroupRow({
  chat,
  selectedId,
  replace,
  preview,
  timeOf,
}: {
  chat: SessionChat
  selectedId?: string
  replace: boolean
  preview: string
  timeOf: (ms?: number) => string
}) {
  const { t } = useLingui()
  const device = useDeviceState()
  const canEditGroup =
    device.state === 'approved' && hasEditableGroupName(chat.focus)
  const { edit, sheet } = useGroupNameEditor({
    worktrees: chat.worktrees,
    description: chat.purpose,
  })
  const anchor = chat.sessions.find((session) => session.tmux_pane)
  const [collapsed, toggle] = useChatCollapsed(chat.key)
  const groupLabel = chat.purpose || chat.title
  // the header already names the group: its repo line holds just the place
  const place = chatPlace({ ...chat, purpose: '' })
  const groupAriaLabel = groupLabel
  const focusTone = chatTone(chat.focus)
  const focusUnavailable = useUnavailableProfile(chat.focus.agent_profile)
  const tone = chat.sessions.some((session) => chatTone(session) === 'waiting')
    ? 'waiting'
    : chat.sessions.some((session) => chatTone(session) === 'error')
      ? 'error'
      : 'done'
  const hasDraft = chat.sessions.some((session) =>
    Boolean(visibleDraft(session.id, selectedId, session.draft ?? '')),
  )
  const header = collapsed ? (
    <Button
      variant="plain"
      size="none"
      type="button"
      data-testid="chat-group-toggle"
      data-chat={chat.key}
      aria-expanded={false}
      title={t`Expand sessions`}
      aria-label={groupAriaLabel}
      onClick={toggle}
      className={cn(
        'list-row w-full min-w-0 select-none text-left',
        CHAT_ROW_BOX,
      )}
    >
      <AgentAvatar
        agent={chat.focus.agent}
        profile={chat.focus.agent_profile}
        size={CHAT_ROW_AVATAR}
        tone={focusTone}
        unavailable={
          focusUnavailable ? (focusUnavailable.note ?? '') : undefined
        }
      />
      <span
        className={cn(
          'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5',
          sessionRowTracks(
            chat.focus.tags,
            chat.focus.upgrade,
            chat.focus.inbox,
            place,
          ),
        )}
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1">
            <ChevronRight
              size={14}
              className="shrink-0 text-brand-label"
              aria-hidden
            />
            <GitFork
              size={12}
              className="shrink-0 text-brand-label"
              aria-hidden
            />
            <span
              className={cn(
                'min-w-0 truncate text-body text-brand-text',
                chat.unread > 0 ? 'font-semibold' : 'font-medium',
              )}
            >
              {groupLabel}
            </span>
            <span className="shrink-0 text-meta text-brand-label tabular-nums">
              · {chat.sessions.length}
            </span>
          </span>
          <span className="shrink-0 text-meta text-brand-label tabular-nums">
            {timeOf(chat.focus.ts || chat.activity)}
          </span>
        </span>
        <span className="flex min-w-0 items-center justify-between gap-2 text-caption leading-5">
          <span className="flex min-w-0 items-center gap-1.5">
            {hasDraft ? <DraftPill /> : null}
            <span
              data-testid="chat-preview"
              data-tone={focusTone}
              className={cn('min-w-0 truncate', statusToneClass(focusTone))}
            >
              {preview}
            </span>
          </span>
          {chat.unread > 0 ? <UnreadBadge tone={tone} n={chat.unread} /> : null}
        </span>
        <SessionTagsSlot
          tags={chat.focus.tags}
          upgrade={chat.focus.upgrade}
          inbox={chat.focus.inbox}
          place={place}
        />
      </span>
    </Button>
  ) : (
    <Button
      variant="plain"
      size="none"
      type="button"
      data-testid="chat-group-toggle"
      data-chat={chat.key}
      aria-expanded={true}
      title={t`Collapse sessions`}
      aria-label={groupAriaLabel}
      onClick={toggle}
      className="flex min-h-8 w-full min-w-0 select-none items-center gap-1.5 px-3 py-1.5 text-left text-caption leading-5 text-brand-muted transition-colors hover:bg-brand-soft"
    >
      <ChevronDown
        size={14}
        className="shrink-0 text-brand-label"
        aria-hidden
      />
      <GitFork size={12} className="shrink-0 text-brand-label" aria-hidden />
      <GroupHeaderLabel label={groupLabel} place={place} />
      <span className="shrink-0 text-meta text-brand-label tabular-nums">
        {chat.sessions.length}
      </span>
    </Button>
  )
  const canStart = Boolean(anchor) && device.state === 'approved'
  return (
    <div>
      {canEditGroup || canStart ? (
        <ContextMenu.Root>
          <ContextMenu.Trigger render={header} />
          <ContextMenu.Portal>
            <ContextMenu.Positioner className="z-[60]">
              <ContextMenu.Popup
                data-deck
                data-testid="chat-group-menu"
                className="motion-pop min-w-44 rounded-card border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
              >
                {canEditGroup ? (
                  <ContextMenu.Item className={menuItemClass} onClick={edit}>
                    <Pencil size={14} aria-hidden />
                    {t`Edit group name`}
                  </ContextMenu.Item>
                ) : null}
                {canStart && anchor ? (
                  <ContextMenu.Item
                    className={menuItemClass}
                    onClick={() =>
                      requestNewSession({
                        repo: chat.repoKey,
                        anchor: anchor.id,
                        group: chat.purpose || chat.title,
                      })
                    }
                  >
                    <Plus size={14} aria-hidden />
                    {t`New session in this group`}
                  </ContextMenu.Item>
                ) : null}
              </ContextMenu.Popup>
            </ContextMenu.Positioner>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : (
        header
      )}
      {sheet}
      {collapsed ? null : (
        <ul className="chat-sublist relative before:pointer-events-none before:absolute before:top-1.5 before:bottom-2 before:left-[18px] before:w-0.5 before:rounded-full before:bg-brand-edge">
          {chat.sessions.map((session) => (
            <li key={session.id}>
              <SessionSubRow
                chat={chat}
                session={session}
                selected={selectedId === session.id}
                replace={replace}
                timeLabel={timeOf(session.ts)}
                onEditGroupName={canEditGroup ? edit : undefined}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** an open group's header: its name, and the repo line a folded row shows
 *  on its bottom line — once when the group is named after it */
function GroupHeaderLabel({ label, place }: { label: string; place: string }) {
  if (label === place)
    return (
      <span
        data-testid="chat-place"
        className="min-w-0 flex-1 truncate font-medium"
      >
        {label}
      </span>
    )
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
      <span className="min-w-0 shrink truncate font-medium">{label}</span>
      <span
        data-testid="chat-place"
        className="min-w-0 shrink-[2] truncate text-meta text-brand-label"
      >
        {place}
      </span>
    </span>
  )
}
