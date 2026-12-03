// 下一个 · <title>  2/5 › — the bar above the composer that walks the 收件箱
// (docs/web-pwa.md "Session views"). It shows once the open session is
// handled — it sits in the inbox queue but no longer needs you (read, or a
// permission / question answered) — and another stop is left; a tap goes
// where Alt+J goes (session-switcher `jump('waiting')`, traced with
// mode=next-bar). 2/5 is that stop's place in the queue as the inbox lists
// it, handled rows included.
import { useLingui } from '@lingui/react/macro'
import { ChevronRight } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { useSessionNav } from './session-switcher'

export function nextStopOf(
  walk: { order: Array<string>; stops: Array<string> },
  current: string,
  next: string | undefined,
) {
  if (!next || next === current) return undefined
  // only a session you came to through the inbox and finished
  if (!walk.order.includes(current) || walk.stops.includes(current))
    return undefined
  return {
    id: next,
    index: walk.order.indexOf(next) + 1,
    total: walk.order.length,
  }
}

export function SessionNextStop({ id }: { id: string }) {
  const { t } = useLingui()
  const nav = useSessionNav(id)
  const stop = nextStopOf(
    nav.queueOf('waiting'),
    id,
    nav.nextInQueue('waiting', id),
  )
  if (!stop) return null
  const row = nav.rows.find((item) => item.id === stop.id)
  const title = row?.title || row?.last_prompt || t`Untitled session`
  return (
    <Button
      variant="plain"
      type="button"
      data-testid="session-next-stop"
      data-next={stop.id}
      aria-keyshortcuts="Alt+J"
      title={t`Next in the inbox (Alt+J)`}
      onClick={() => nav.jump('waiting', 1, { via: 'next-bar' })}
      className="key-press flex min-h-10 w-full items-center gap-2 rounded-xl bg-brand-soft px-3 text-left text-meta text-brand-text"
    >
      <span className="shrink-0 text-brand-label">{t`Next session`}</span>
      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
      <span className="shrink-0 text-brand-label tabular-nums">
        {stop.index}/{stop.total}
      </span>
      <ChevronRight
        size={16}
        aria-hidden
        className="shrink-0 text-brand-label"
      />
    </Button>
  )
}
