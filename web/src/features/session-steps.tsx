// The running turn's task list (Agy update_steps, host agent_agy_steps.go),
// one line above the composer: which step of how many, what it is, how long
// it has been on. Tap or `s` for the whole list. The host drops it once every
// step is settled or the turn ends.
import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'

import { Led } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { formatElapsed, useNow } from '#/lib/turn-progress'
import { cn } from '#/lib/utils'
import { jumpPending } from './console-jump-keys'

export type StepList = {
  items: Array<{ title: string; status: string }>
  /** ms: when the current step became current */
  since?: number
}

const MARK: Partial<Record<string, string>> = {
  done: '✓',
  in_progress: '●',
  failed: '✗',
  skipped: '–',
}

/** The step in progress, else the first one still to do (host stepList.current). */
export function currentStep(items: StepList['items']) {
  const active = items.findIndex((item) => item.status === 'in_progress')
  return active >= 0
    ? active
    : items.findIndex(
        (item) => !['done', 'failed', 'skipped'].includes(item.status),
      )
}

export function SessionSteps({
  steps,
  waiting = false,
}: {
  steps?: StepList
  /** the agent waits on the person */
  waiting?: boolean
}) {
  const items = steps?.items ?? []
  const at = currentStep(items)
  if (at < 0) return null
  return (
    <StepsPanel items={items} at={at} since={steps?.since} waiting={waiting} />
  )
}

function StepsPanel({
  items,
  at,
  since,
  waiting,
}: {
  items: StepList['items']
  at: number
  since?: number
  waiting: boolean
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const now = useNow(since !== undefined)
  const label = {
    done: t`Done`,
    in_progress: t`In progress`,
    failed: t`Failed`,
    skipped: t`Skipped`,
  } as Partial<Record<string, string>>
  const toggle = (via: 'tap' | 'key') => {
    trace('session-steps', { open: !open, via, step: at + 1 })
    setOpen(!open)
  }
  const latest = useRef(toggle)
  latest.current = toggle
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key !== 's' ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[role=dialog], [role=alertdialog]') ||
        jumpPending()
      )
        return
      event.preventDefault()
      latest.current('key')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <section
      data-testid="session-steps"
      className="overflow-hidden rounded-card bg-brand-surface"
    >
      <Button
        variant="plain"
        type="button"
        aria-expanded={open}
        onClick={() => toggle('tap')}
        className="flex min-h-10 w-full min-w-0 items-center gap-2 px-3 text-left text-caption"
      >
        <Led tone={waiting ? 'waiting' : 'running'} size={9} />
        <span className="shrink-0 font-medium text-brand-muted tabular-nums">
          {`${at + 1}/${items.length}`}
        </span>
        <span className="min-w-0 flex-1 truncate">{items[at].title}</span>
        {since !== undefined ? (
          <span
            data-live
            className="shrink-0 text-meta text-brand-label tabular-nums"
          >
            {formatElapsed(now - since)}
          </span>
        ) : null}
        <span
          aria-hidden
          className={cn('text-brand-label transition', open && 'rotate-90')}
        >
          ›
        </span>
      </Button>
      {open ? (
        <ol className="grid max-h-[40dvh] gap-1.5 overflow-y-auto border-t border-brand-edge px-3 py-2 text-caption">
          {items.map((item, index) => (
            <li
              key={index}
              aria-current={index === at ? 'step' : undefined}
              className={cn(
                'grid grid-cols-[1rem_minmax(0,1fr)] gap-1',
                index === at ? 'font-medium' : 'text-brand-muted',
              )}
            >
              <span
                role="img"
                aria-label={label[item.status] ?? t`To do`}
                className={cn(
                  item.status === 'done' && 'text-status-done',
                  item.status === 'in_progress' && 'text-status-running',
                  item.status === 'failed' && 'text-status-error',
                )}
              >
                {MARK[item.status] ?? '○'}
              </span>
              <span className="break-words">{item.title}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}
