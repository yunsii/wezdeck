// A worktree's foldable chat row keeps each agent session directly reachable.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { ChevronDown, ChevronRight, GitFork, Pencil, Plus } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { useDeviceState } from './device-state'
import { visibleDraft } from '#/lib/use-draft'
import { cn } from '#/lib/utils'
import { useRowLead } from './repo-avatar'
import { RowLeadAvatar } from './session-row-lead'
import {
  DraftPill,
  RowPreview,
  useChatPreviewLabels,
} from './session-chat-badges'
import { useUnavailableProfile } from './agent-profiles'
import { needsAttention } from './console-sessions'
import type { SessionChat } from './session-chats'
import { chatPlace, chatPreview, chatTone, rowRepoLabel } from './session-chats'
import { useChatCollapsed } from './session-collapse'
import { requestNewSession } from './session-new'
import { hasEditableGroupName } from './session-order'
import { useGroupNameEditor } from './session-purpose'
import { SessionRow } from './session-row'
import { PlacedMark } from './placed-mark'
import type { ViewChat } from './session-view-groups'
import { GroupProgress, PendingMemberRow } from './session-spawn-rows'
import { SessionTagsSlot, sessionRowTracks } from './session-tags-editor'
import { CHAT_ROW_BOX } from './session-row-geometry'

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-control px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

export function ChatGroupRow({
  chat,
  selectedId,
  replace,
  preview,
  timeOf,
}: {
  chat: SessionChat | ViewChat
  selectedId?: string
  replace: boolean
  preview: string
  timeOf: (ms?: number) => string
}) {
  const { t } = useLingui()
  const placed = 'placed' in chat && chat.placed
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
  const place = chatPlace({ ...chat, purpose: '' }, useRowLead() !== 'repo')
  // open, each row's avatar is its repository: only a workstation's name,
  // which no avatar tells, is left to say
  const station = chatPlace({ ...chat, purpose: '', spawn: undefined }, false)
  const groupAriaLabel = groupLabel
  const pending = chat.spawn?.pending ?? []
  const count = chat.sessions.length + pending.length
  const labels = useChatPreviewLabels()
  const focusTone = chatTone(chat.focus)
  const focusUnavailable = useUnavailableProfile(chat.focus.agent_profile)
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
      <RowLeadAvatar
        session={chat.focus}
        repo={rowRepoLabel(chat.focus)}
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
              · {count}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-meta text-brand-label tabular-nums">
            <PlacedMark placed={placed} />
            {timeOf(chat.focus.ts || chat.activity)}
          </span>
        </span>
        <span className="flex min-w-0 items-center justify-between gap-2 text-caption leading-5">
          {chat.spawn ? (
            <span className="flex min-w-0 items-center gap-1.5">
              {hasDraft ? <DraftPill /> : null}
              <GroupProgress chat={chat} />
            </span>
          ) : (
            <RowPreview
              tone={focusTone}
              text={preview}
              activity={chat.focus.activity}
              draft={hasDraft}
            />
          )}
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
      <GroupHeaderLabel label={groupLabel} station={station} />
      <PlacedMark placed={placed} />
      <span className="shrink-0 text-meta text-brand-label tabular-nums">
        {count}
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
                        repo: anchor.repo_root || chat.repoKey,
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
              <SessionRow
                member
                chat={chat}
                session={session}
                selected={selectedId === session.id}
                replace={replace}
                preview={chatPreview(session, labels)}
                timeLabel={timeOf(session.ts)}
                // the avatar already is the repository
                place=""
                unread={needsAttention(session)}
                onEditGroupName={canEditGroup ? edit : undefined}
              />
            </li>
          ))}
          {pending.map((member) => (
            <li key={`pending:${member.key}`}>
              <PendingMemberRow group={chat.spawn?.id ?? ''} member={member} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** an open group's header: its name, and its workstation's when that differs */
function GroupHeaderLabel({
  label,
  station,
}: {
  label: string
  station: string
}) {
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
      <span className="min-w-0 shrink truncate font-medium">{label}</span>
      {station && station !== label ? (
        <span
          data-testid="chat-place"
          className="min-w-0 shrink-[2] truncate text-meta text-brand-label"
        >
          {station}
        </span>
      ) : null}
    </span>
  )
}
