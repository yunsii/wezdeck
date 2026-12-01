// Aggregate agent status for the 会话 list — the Web successor of the old
// terminal right-status counter (▲ waiting ⟳ running ✓ done). Counts are the
// same rows Alt+j / Alt+l / Alt+k cycle (session-switcher JUMP_KINDS), across
// every session regardless of the tag filter. A chip jumps to the next session
// of that kind in list order; zero kinds hide, all-zero hides the strip.
// Wide split: pinned under the list column. Phone: inside the sticky list head.
import { useLingui } from '@lingui/react/macro'

import { Led } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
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
  const shown = ORDER.filter(({ kind }) => nav.counts[kind] > 0)
  if (!shown.length) return null
  return (
    <div
      role="toolbar"
      aria-label={t`Agent status`}
      data-testid="session-status-strip"
      className={cn('flex min-w-0 items-center gap-1', head && '-mx-2 -my-1')}
    >
      {shown.map(({ kind, key }) => {
        const count = nav.counts[kind]
        const label = labels[kind]
        return (
          <Button
            variant="plain"
            key={kind}
            type="button"
            data-status={kind}
            data-count={count}
            title={t`Next session: ${label} (${key})`}
            onClick={() => {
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
            <Led tone={kind} size={10} />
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
