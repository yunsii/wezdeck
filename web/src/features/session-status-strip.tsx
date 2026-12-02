// Aggregate agent status for the 会话 list — the Web successor of the old
// terminal right-status counter (▲ waiting ⟳ running ✓ done). Counts are the
// same rows Alt+j / Alt+l / Alt+k cycle (session-switcher JUMP_KINDS), across
// every session regardless of the tag filter. The three chips hold their
// places: a zero kind shows 0 dimmed, only all-zero hides the strip. A chip
// walks the fixed list order down from the focus (wrapping).
// Wide split (under the list column): opens the next one in place.
// Phone (inside the sticky list head): 运行中 highlights and scrolls to the
// next one in the list (session-cycle) — tapping the row opens it; 等你 and
// 已完成 need an action, so they open the next one (push, back returns).
import { useLingui } from '@lingui/react/macro'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { StatusDot } from './agent-avatar'
import { setChatCollapsed } from './session-collapse'
import {
  cycledSession,
  firstVisibleRow,
  revealCycled,
  setCycledSession,
} from './session-cycle'
import { useSessionNav } from './session-switcher'
import type { JumpKind } from './session-switcher'

const ORDER: Array<{ kind: JumpKind; key: string }> = [
  { kind: 'waiting', key: 'Alt+J' },
  { kind: 'running', key: 'Alt+L' },
  { kind: 'done', key: 'Alt+K' },
]

export function SessionStatusStrip({
  selected,
  replace,
  head = false,
}: {
  selected?: string
  /** wide split swaps the pane in place; a phone pushes the detail */
  replace: boolean
  /** inside the phone's sticky list head (chips align with the search row) */
  head?: boolean
}) {
  const { t } = useLingui()
  const nav = useSessionNav(selected ?? '')
  const labels: Record<JumpKind, string> = {
    waiting: t`Waiting on you`,
    running: t`Running`,
    done: t`Done`,
  }
  if (ORDER.every(({ kind }) => nav.counts[kind] === 0)) return null
  const chatOf = (id: string) =>
    nav.chats.find((chat) => chat.sessions.some((row) => row.id === id))
  /** phone: the next stop below the highlight (or the first row on screen) */
  const cycle = (kind: JumpKind) => {
    const from = cycledSession()
    // a lone stop answers itself again: the tap scrolls back to it
    const to = from
      ? (nav.nextOf(kind, from) ??
        (nav.nextOf(kind, from, 1, true) === from ? from : undefined))
      : nav.nextOf(
          kind,
          firstVisibleRow(
            (key) =>
              nav.chats.find((chat) => chat.key === key)?.sessions[0]?.id,
          ),
          1,
          true,
        )
    if (!to) return { to, via: 'none' }
    const chat = chatOf(to)
    if (chat) setChatCollapsed(chat.key, false)
    setCycledSession(to)
    // the folded group paints its rows on the next frame
    requestAnimationFrame(() => {
      if (!revealCycled(to)) nav.go(to, { replace: false })
    })
    return { to, via: from ? 'next' : 'screen' }
  }
  return (
    <div
      role="toolbar"
      aria-label={t`Agent status`}
      data-testid="session-status-strip"
      className={cn('flex min-w-0 items-center gap-1', head && '-mx-2 -my-1')}
    >
      {ORDER.map(({ kind, key }) => {
        const count = nav.counts[kind]
        const label = labels[kind]
        const empty = count === 0
        return (
          <Button
            variant="plain"
            key={kind}
            type="button"
            data-status={kind}
            data-count={count}
            disabled={empty}
            title={t`Next session: ${label} (${key})`}
            onClick={() => {
              // phone: 运行中 only needs a look, so it walks the list in
              // place; 等你 / 已完成 want an action, so they open
              if (head && kind === 'running') {
                const from = cycledSession()
                const { to, via } = cycle(kind)
                trace('session-follow', {
                  action: 'status-cycle',
                  status: kind,
                  count,
                  from,
                  to: to ?? '',
                  via,
                })
                return
              }
              const to = nav.jump(kind, 1, { replace })
              trace('session-follow', {
                action: 'status-jump',
                status: kind,
                count,
                from: selected ?? '',
                to: to ?? '',
              })
            }}
            className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-control px-2 text-meta text-brand-muted outline-none hover:bg-brand-edge/40 focus-visible:ring-2 focus-visible:ring-brand-running"
          >
            <StatusDot tone={kind} size={10} />
            <span className="font-mono text-brand-text tabular-nums">
              {count}
            </span>
            <span className="truncate">{label}</span>
          </Button>
        )
      })}
    </div>
  )
}
