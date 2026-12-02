// Line 2 of a running session row (docs/remote-sessions.md 进行中 progress):
// the agent's newest step, rolled in when it changes — the old line scrolls
// up out of the one-line box, the new one up into it (transform only, no
// opacity: docs/web-motion.md keeps opacity animations out of the split
// scroller; under reduced motion it simply swaps). A tool call reads
// "<tool> <target>" as on the detail page: the name quiet, the target in
// text colour. The first paint does not animate.
import { AnimatePresence, m } from 'motion/react'

import { DURATION, EASE } from '#/lib/motion'
import { cn } from '#/lib/utils'
import type { SessionActivity } from './session-card'

const ROLL = {
  initial: { y: '100%' },
  animate: {
    y: 0,
    transition: { duration: DURATION.medium, ease: EASE.enter },
  },
  exit: {
    y: '-100%',
    transition: { duration: DURATION.short, ease: EASE.exit },
  },
} as const

function Parts({
  text,
  activity,
}: {
  text: string
  activity?: SessionActivity
}) {
  const tool = activity?.role === 'tool' ? activity.tool : undefined
  if (tool && activity?.text === text && text.startsWith(`${tool} `))
    return (
      <>
        <span className="text-brand-label">{tool}</span>{' '}
        <span className="text-brand-text">{text.slice(tool.length + 1)}</span>
      </>
    )
  return <>{text}</>
}

export function ActivityLine({
  text,
  activity,
  tone,
  testId,
  className,
}: {
  text: string
  activity?: SessionActivity
  tone: string
  testId: string
  className?: string
}) {
  return (
    <span
      data-testid={testId}
      data-tone={tone}
      data-activity={activity ? activity.role : undefined}
      className={cn(
        'relative block h-5 min-w-0 flex-1 overflow-hidden leading-5',
        className,
      )}
    >
      {/* popLayout: the leaving line steps out of the flow, so the box keeps
          the new line's width and never collapses */}
      <AnimatePresence initial={false} mode="popLayout">
        <m.span key={text} {...ROLL} className="block truncate">
          <Parts text={text} activity={activity} />
        </m.span>
      </AnimatePresence>
    </span>
  )
}
