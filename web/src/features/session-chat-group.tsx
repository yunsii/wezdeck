// A worktree's foldable chat row keeps each agent session directly reachable.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  CheckCheck,
  ChevronDown,
  ChevronRight,
  GitFork,
  Hash,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'

import { Button } from '#/components/ui/button'
import { useLocale } from '#/lib/locale-context'
import { recordVisit } from '#/lib/session-visits'
import { visibleDraft } from '#/lib/use-draft'
import { cn } from '#/lib/utils'
import { AgentAvatar, agentLabel } from './agent-avatar'
import { DraftPill } from './session-chat-badges'
import { useUnavailableProfile } from './agent-profiles'
import {
  humanPrompt,
  needsAttention,
  prefetchSession,
} from './console-sessions'
import type { SessionCard } from './console-sessions'
import { useCopySessionReference } from './copy-reference'
import { useDeleteSession } from './session-delete'
import { useSessionDeletePending } from './session-delete-state'
import { useDeviceState } from './device-state'
import { clearable, useClearSession } from './session-clear'
import type { ChatTone, SessionChat } from './session-chats'
import { chatTone } from './session-chats'
import { useChatCollapsed } from './session-collapse'
import { openSessionRowMenu, SessionPinMenuItem } from './session-pin'
import { requestNewSession } from './session-new'
import { hasEditableGroupName } from './session-order'
import { useGroupNameEditor } from './session-purpose'
import { pinGroupLabel, SessionGroupPinCount } from './session-group-pin-count'
import { SwipeActions } from './session-row-swipe'

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-lg px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

const statusToneClass = (tone: ChatTone) =>
  cn(
    tone === 'waiting' && 'text-brand-waiting',
    tone === 'done' && 'text-brand-done',
    tone === 'error' && 'text-brand-error',
    tone === 'running' && 'text-brand-running',
    tone === 'idle' && 'text-brand-muted',
  )

function UnreadBadge({ tone, n }: { tone: string; n: number }) {
  return (
    <span
      data-testid="chat-unread"
      data-tone={tone}
      className={cn(
        'inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-meta font-semibold',
        tone === 'done'
          ? 'bg-brand-done text-[#0b1a12]'
          : tone === 'error'
            ? 'bg-brand-error text-white'
            : 'bg-brand-waiting text-[#1b1406]',
      )}
    >
      {n}
    </span>
  )
}

function useSubRowStatusLabel(session: SessionCard, tone: ChatTone) {
  const { t } = useLingui()
  return session.restart_pending
    ? t`Restarting…`
    : {
        idle: '',
        running: t`Working`,
        waiting: t`Waiting on you`,
        done: t`Done`,
        error: t`Failed`,
      }[tone]
}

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
  const { locale } = useLocale()
  const device = useDeviceState()
  const copyReference = useCopySessionReference()
  const { clear } = useClearSession()
  const client = useQueryClient()
  const unavailable = useUnavailableProfile(session.agent_profile)
  const tone = chatTone(session)
  const title = session.title?.trim()
  const prompt =
    (tone === 'done' || tone === 'error' || tone === 'idle'
      ? session.last_reply
      : '') || humanPrompt(session.last_prompt).trim()
  const rawDraft = session.draft?.trim() ?? ''
  const activeId = selected ? session.id : undefined
  const draft = visibleDraft(session.id, activeId, rawDraft)
  // Keep compact independent of `selected`: toggling selection on an empty
  // idle row with a draft must not collapse its second line and jump rows below.
  const compact =
    tone === 'idle' && !(title || prompt || rawDraft || session.restart_pending)
  const statusLabel = useSubRowStatusLabel(session, tone)
  const warm = () => prefetchSession(client, session.id)
  const canClear =
    device.state === 'approved' &&
    clearable(session.status, session.waiting_kind)
  const { ask: deleteSession, confirmation } = useDeleteSession()
  const deleting = useSessionDeletePending(session.id)
  const canManage = device.state === 'approved' && Boolean(session.tmux_pane)
  const copy = () => copyReference(session.id)
  const startSibling = () =>
    requestNewSession({
      repo: chat.repoKey,
      anchor: session.id,
      group: chat.purpose || chat.title,
    })
  return (
    <SwipeActions
      id={session.id}
      hidden={deleting}
      overlay={confirmation}
      left={{
        label: t`Copy reference`,
        className: 'bg-brand-soft text-brand-text',
        testId: 'chat-swipe-copy',
        onAction: copy,
      }}
      right={
        canClear
          ? {
              label: t`Mark read`,
              busyLabel: t`Clearing…`,
              className: 'bg-brand-done text-white',
              testId: 'chat-swipe-mark-read',
              onAction: () => clear(session.id),
            }
          : undefined
      }
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger
          data-testid="session-row-menu"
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
            onClick={() => recordVisit(chat.key)}
            onPointerEnter={warm}
            onPointerDown={warm}
            onFocus={warm}
            onKeyDown={openSessionRowMenu}
            className={cn(
              'list-row flex items-center gap-3 pr-3 pl-7 py-2',
              compact ? 'min-h-14' : 'min-h-16',
              selected && 'row-selected',
            )}
          >
            <AgentAvatar
              agent={session.agent}
              profile={session.agent_profile}
              size={36}
              tone={tone}
              unavailable={unavailable ? (unavailable.note ?? '') : undefined}
            />
            <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">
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
              {rawDraft || prompt || statusLabel ? (
                <span
                  data-testid="session-preview"
                  data-tone={tone}
                  className="flex min-h-5 min-w-0 items-center justify-between gap-2 text-caption leading-5 text-brand-muted"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {statusLabel ? (
                      <span className={cn('shrink-0', statusToneClass(tone))}>
                        {statusLabel}
                      </span>
                    ) : null}
                    {draft ? <DraftPill /> : null}
                    {prompt ? <span className="truncate">{prompt}</span> : null}
                  </span>
                  {needsAttention(session) ? (
                    <UnreadBadge tone={tone} n={1} />
                  ) : null}
                </span>
              ) : null}
            </span>
          </Link>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-[60]">
            <ContextMenu.Popup
              data-deck
              data-testid="session-row-context-menu"
              className="motion-pop min-w-44 rounded-xl border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
            >
              <ContextMenu.Item
                data-testid="session-row-copy-reference"
                onClick={() => void copy()}
                className={menuItemClass}
              >
                <Hash size={14} aria-hidden />
                {t`Copy reference`}
              </ContextMenu.Item>
              {onEditGroupName ? (
                <ContextMenu.Item
                  className={menuItemClass}
                  onClick={onEditGroupName}
                >
                  <Pencil size={14} aria-hidden />
                  {t`Edit group name`}
                </ContextMenu.Item>
              ) : null}
              {device.state === 'approved' ? (
                <SessionPinMenuItem row={session} className={menuItemClass} />
              ) : null}
              {canManage ? (
                <>
                  <ContextMenu.Item
                    className={menuItemClass}
                    onClick={startSibling}
                  >
                    <Plus size={14} aria-hidden />
                    {t`New session in this group`}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    className={menuItemClass}
                    onClick={() => deleteSession(session, selected)}
                  >
                    <Trash2
                      size={14}
                      aria-hidden
                      className="text-brand-error"
                    />
                    {t`Archive session`}
                  </ContextMenu.Item>
                </>
              ) : null}
              {canClear ? (
                <ContextMenu.Item
                  data-testid="session-row-mark-read"
                  onClick={() => void clear(session.id)}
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
    worktree: chat.key,
    description: chat.purpose,
  })
  const anchor = chat.sessions.find((session) => session.tmux_pane)
  const [collapsed, toggle] = useChatCollapsed(chat.key)
  const groupLabel = chat.purpose || chat.title
  const groupAriaLabel = pinGroupLabel(
    groupLabel,
    chat.pinnedCount,
    t`Pinned session`,
  )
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
      className="list-row flex min-h-16 w-full min-w-0 select-none items-center gap-3 px-3 py-2 text-left"
    >
      <AgentAvatar
        agent={chat.focus.agent}
        profile={chat.focus.agent_profile}
        size={40}
        tone={focusTone}
        unavailable={
          focusUnavailable ? (focusUnavailable.note ?? '') : undefined
        }
      />
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">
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
            <SessionGroupPinCount count={chat.pinnedCount} />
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
      <span className="min-w-0 flex-1 truncate font-medium">{groupLabel}</span>
      <span className="shrink-0 text-meta text-brand-label tabular-nums">
        {chat.sessions.length}
      </span>
      <SessionGroupPinCount count={chat.pinnedCount} />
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
                className="motion-pop min-w-44 rounded-xl border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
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
