// Line 2 of a running session row (docs/remote-sessions.md 进行中 progress):
// the agent's newest step, rolled in when it changes. The old and new lines
// stand in one column that moves up a line as a whole, so they stay exactly a
// line apart on every frame — two lines animated apart (an exit and an entry)
// drifted by a frame or overlapped and read as a jolt (2026-12-03). Transform
// only, no opacity (docs/web-motion.md keeps opacity animations out of the
// split scroller); under reduced motion it simply swaps. A tool call reads
// "<tool> <target>" as on the detail page: the name quiet, the target in
// text colour. The first paint does not animate.
//
// The reel sits outside its row's presence: rows on screen when the list
// first rendered carry `AnimatePresence initial={false}` for good (motion
// memoises the context without `initial`), and every m.* mounted inside them
// later starts at its end — the reel never rolled in the real list, only in
// the demo (2026-12-03).
import { useState } from 'react'
import { PresenceContext, m } from 'motion/react'

import { DURATION, EASE } from '#/lib/motion'
import { cn } from '#/lib/utils'
import type { SessionActivity } from './session-card'

const REEL = { duration: DURATION.medium, ease: EASE.standard }
type Line = { text: string; activity?: SessionActivity }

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
  // the reel: the line rolling out (none on first paint) and the one in view
  const [reel, setReel] = useState<{ from?: Line; to: Line; turn: number }>({
    to: { text, activity },
    turn: 0,
  })
  if (reel.to.text !== text)
    setReel({ from: reel.to, to: { text, activity }, turn: reel.turn + 1 })
  const line = (item: Line, role: string) => (
    <span data-line={role} className="block h-5 truncate">
      <Parts text={item.text} activity={item.activity} />
    </span>
  )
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
      {reel.from ? (
        <PresenceContext.Provider value={null}>
          <m.span
            key={reel.turn}
            className="block"
            initial={{ y: 0 }}
            animate={{ y: '-50%' }}
            transition={REEL}
          >
            {line(reel.from, 'out')}
            {line(reel.to, 'in')}
          </m.span>
        </PresenceContext.Provider>
      ) : (
        line(reel.to, 'in')
      )}
    </span>
  )
}
