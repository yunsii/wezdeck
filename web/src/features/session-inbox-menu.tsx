// A session row's 收件箱 actions in its context menu (session-row-menu.tsx):
// 处理完 (out of the inbox until the agent wants you again), 稍后 (3 小时后 /
// 1 天后 / 3 天后 / 1 周后 / 自定义; a new turn brings it back early), 标星
// (stays under 待跟进), 置底 (below the rest until undone). Writes go through session-inbox.ts.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import {
  AlarmClock,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronRight,
  Star,
  StarOff,
} from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Sheet } from '#/components/ui/sheet'
import type { SessionCard, SessionInbox } from './session-card'
import { SNOOZE_PRESETS, snoozeMarked, writeInbox } from './session-inbox'
import type { InboxOp, InboxRecycle } from './session-inbox'

const SnoozeContext = createContext<(row: SessionCard) => void>(() => {})

export function useInboxAction() {
  const client = useQueryClient()
  const { t } = useLingui()
  // 处理完 asks the host to recycle a delivered checkout (10 s, 保留 undoes)
  const recycled = (id: string, recycle: InboxRecycle | undefined) => {
    if (recycle?.pending) {
      toast(t`Done. The worktree is recycled in 10 seconds`, {
        id: `recycle-${id}`,
        duration: Math.max(1_000, (recycle.at ?? 0) - Date.now()),
        action: {
          label: t`Keep`,
          onClick: () => {
            writeInbox(client, [id], 'keep').catch(() => undefined)
          },
        },
      })
    } else if (recycle?.reason === 'dirty') {
      toast(t`Done. The worktree has uncommitted changes, so it stays`)
    } else if (recycle?.reason === 'undelivered') {
      toast(
        t`Done. The worktree has work not on the main branch yet, so it stays`,
      )
    } else if (
      recycle?.reason === 'in_use' ||
      recycle?.reason === 'other_session' ||
      recycle?.reason === 'other_conversation'
    ) {
      toast(t`Done. Something else still uses the worktree, so it stays`)
    } else if (recycle?.reason === 'running') {
      toast(t`Done. The agent is still working, so the worktree stays`)
    } else if (
      recycle?.reason &&
      // a workstation or a main checkout is never recycled: nothing to say
      recycle.reason !== 'unmanaged' &&
      recycle.reason !== 'no_checkout'
    ) {
      toast(t`Done. The worktree could not be checked, so it stays`)
    }
  }
  return (ids: Array<string>, op: InboxOp, until = 0) =>
    writeInbox(client, ids, op, until, op === 'archive' && ids.length === 1)
      .then((reply) => {
        if (op === 'archive' && ids[0]) recycled(ids[0], reply?.recycle)
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t`Could not update the inbox`,
        )
      })
}

/** mounts the 自定义 snooze sheet for the rows under it */
export function SnoozeProvider({ children }: { children: React.ReactNode }) {
  const [row, setRow] = useState<SessionCard | null>(null)
  return (
    <SnoozeContext.Provider value={setRow}>
      {children}
      {row ? <CustomSnooze row={row} onClose={() => setRow(null)} /> : null}
    </SnoozeContext.Provider>
  )
}

/** `YYYY-MM-DDTHH:mm` in local time, for a datetime-local input */
function localInput(ms: number) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}

function CustomSnooze({
  row,
  onClose,
}: {
  row: SessionCard
  onClose: () => void
}) {
  const { t } = useLingui()
  const act = useInboxAction()
  const [value, setValue] = useState(() =>
    localInput(Date.now() + 24 * 3_600_000),
  )
  const until = new Date(value).getTime()
  const valid = Number.isFinite(until) && until > Date.now()
  const submit = () => {
    if (!valid) return
    onClose()
    void act([row.id], 'snooze', until)
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={t`Snooze until`}
    >
      <form
        className="grid gap-3 p-4"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Input
          type="datetime-local"
          autoFocus
          aria-label={t`Snooze until`}
          value={value}
          min={localInput(Date.now())}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="submit" disabled={!valid}>
          {t`Snooze`}
        </Button>
      </form>
    </Sheet>
  )
}

export function InboxMenuItems({
  row,
  className,
}: {
  row: SessionCard
  className: string
}) {
  const { t } = useLingui()
  const act = useInboxAction()
  const openCustom = useContext(SnoozeContext)
  const inbox = row.inbox
  if (!inbox || row.ticket_id) return null
  const labels: Record<(typeof SNOOZE_PRESETS)[number]['id'], string> = {
    '3h': t`In 3 hours`,
    '1d': t`In 1 day`,
    '3d': t`In 3 days`,
    '1w': t`In 1 week`,
  }
  return (
    <>
      {inbox.in || inbox.snooze_until ? (
        <ContextMenu.Item
          data-testid="inbox-archive"
          className={className}
          onClick={() => void act([row.id], 'archive')}
        >
          <Check size={14} aria-hidden />
          {t`Mark done`}
        </ContextMenu.Item>
      ) : null}
      <ContextMenu.SubmenuRoot>
        <ContextMenu.SubmenuTrigger
          data-testid="inbox-snooze"
          className={className}
        >
          <AlarmClock size={14} aria-hidden />
          {t`Snooze`}
          {/* a trailing hint, not a second prefix icon */}
          <span className="ml-auto flex" aria-hidden>
            <ChevronRight size={14} />
          </span>
        </ContextMenu.SubmenuTrigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-[61]">
            <ContextMenu.Popup
              data-deck
              className="motion-pop min-w-36 rounded-card border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
            >
              {SNOOZE_PRESETS.map((preset) => (
                <ContextMenu.Item
                  key={preset.id}
                  data-testid={`inbox-snooze-${preset.id}`}
                  className={className}
                  onClick={() =>
                    void act([row.id], 'snooze', Date.now() + preset.ms)
                  }
                >
                  {labels[preset.id]}
                </ContextMenu.Item>
              ))}
              <ContextMenu.Item
                className={className}
                onClick={() => openCustom(row)}
              >
                {t`Custom…`}
              </ContextMenu.Item>
              {inbox.snooze_until ? (
                <ContextMenu.Item
                  className={className}
                  onClick={() => void act([row.id], 'snooze', 0)}
                >
                  {t`Cancel snooze`}
                </ContextMenu.Item>
              ) : null}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.SubmenuRoot>
      <ContextMenu.Item
        data-testid="inbox-star"
        className={className}
        onClick={() => void act([row.id], inbox.starred ? 'unstar' : 'star')}
      >
        {inbox.starred ? (
          <StarOff size={14} aria-hidden />
        ) : (
          <Star size={14} aria-hidden />
        )}
        {inbox.starred ? t`Unstar` : t`Star`}
      </ContextMenu.Item>
      <SinkMenuItem
        ids={[row.id]}
        sunk={Boolean(inbox.sunk)}
        className={className}
      />
    </>
  )
}

/** 置底 / 取消置底, for one session or every session of a group */
export function SinkMenuItem({
  ids,
  sunk,
  className,
}: {
  ids: Array<string>
  sunk: boolean
  className: string
}) {
  const { t } = useLingui()
  const act = useInboxAction()
  const Icon = sunk ? ArrowUpFromLine : ArrowDownToLine
  return (
    <ContextMenu.Item
      data-testid="inbox-sink"
      className={className}
      onClick={() => void act(ids, sunk ? 'unsink' : 'sink')}
    >
      <Icon size={14} aria-hidden />
      {sunk ? t`Stop keeping at bottom` : t`Keep at bottom`}
    </ContextMenu.Item>
  )
}

/** 会话信息's 收件箱 buttons (the keyboard / pointer path off the list) */
export function InboxButtons({ row }: { row: SessionCard | undefined }) {
  const { t } = useLingui()
  const act = useInboxAction()
  const inbox = row?.inbox
  if (!row || !inbox || row.ticket_id) return null
  const button =
    'flex min-h-11 items-center justify-center gap-2 rounded-card border border-brand-edge px-3 text-body font-medium'
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button
        variant="plain"
        type="button"
        data-write
        disabled={!inbox.in && !inbox.snooze_until}
        onClick={() => void act([row.id], 'archive')}
        className={button}
      >
        <Check size={14} aria-hidden />
        {t`Mark done`}
      </Button>
      <Button
        variant="plain"
        type="button"
        data-write
        onClick={() => void act([row.id], inbox.starred ? 'unstar' : 'star')}
        className={button}
      >
        {inbox.starred ? (
          <StarOff size={14} aria-hidden />
        ) : (
          <Star size={14} aria-hidden />
        )}
        {inbox.starred ? t`Unstar` : t`Star`}
      </Button>
      <Button
        variant="plain"
        type="button"
        data-write
        data-testid="info-sink"
        onClick={() => void act([row.id], inbox.sunk ? 'unsink' : 'sink')}
        className={`${button} col-span-2`}
      >
        {inbox.sunk ? (
          <ArrowUpFromLine size={14} aria-hidden />
        ) : (
          <ArrowDownToLine size={14} aria-hidden />
        )}
        {inbox.sunk ? t`Stop keeping at bottom` : t`Keep at bottom`}
      </Button>
    </div>
  )
}

/** 稍后 · 周三 09:00 on a snoozed row, 到期 on one that came back */
/** 标星: a small star leading the row's bottom line */
export function StarMark({ inbox }: { inbox?: SessionInbox }) {
  const { t } = useLingui()
  if (!inbox?.starred) return null
  return (
    <Star
      size={12}
      data-testid="session-star-mark"
      role="img"
      aria-label={t`Starred`}
      className="shrink-0 fill-status-waiting text-status-waiting"
    />
  )
}

export function InboxTag({ inbox }: { inbox?: SessionInbox }) {
  const { t, i18n } = useLingui()
  if (!inbox || !snoozeMarked(inbox)) return null
  const when = i18n.date(new Date(inbox.snooze_until ?? 0), {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
  const label = inbox.due ? t`Snooze due` : t`Snoozed · ${when}`
  return (
    <span
      data-testid="session-inbox-tag"
      data-color={inbox.due ? 'amber' : undefined}
      className="session-tag shrink-0 py-px text-meta leading-4"
    >
      {label}
    </span>
  )
}
