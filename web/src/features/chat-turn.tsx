// The turn line at the foot of the thread: what the agent does now, or how
// long its last turn took — "运行中… 4m 09s · ↓ 19.1k tokens", "正在压缩上下文…
// 36s", then "用时 36s · 13:42 完成" (Claude Code's "Cooked for 36s").
// One row in one place whose text changes: it used to appear only once the
// host said running (a poll after the send) and vanish when the turn ended,
// so the thread jumped twice per turn (docs/web-pwa.md "Layout stability").
// Working shows at once after a send (optimistic), timed from the send,
// until the host's own turn_started takes over.
import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import { useLingui } from '@lingui/react/macro'
import { useRef } from 'react'

import { Led } from '#/components/deck/led'
import { PopoverContent } from '#/components/ui/popover'
import {
  formatElapsed,
  formatTokenRate,
  formatTokens,
  useNow,
} from '#/lib/turn-progress'
import { SESSION_SEND_TTL_MS } from '#/lib/optimistic-state-project'
import { cn } from '#/lib/utils'
import type { Message, Pending } from './chat-thread'
import { BackgroundTasks } from './session-background'
import type { BgTask } from './session-background'

/** The running turn, from hooks (lib/turn-progress.ts). */
export type Activity = {
  /** ms: when the turn began (attention turn_started) */
  since?: number
  /** ms: when a context compaction began; set only while it runs */
  compactSince?: number
  /** ms: the transcript's last write while a reply is being written */
  quietSince?: number
  /** output tokens of the turn so far */
  tokens?: number
  /** effective output rate in tok/s (OTel primary, transcript fallback) */
  rate?: number
  /** rate comes from the transcript fallback (shown as `~N tok/s`) */
  rateEstimated?: boolean
}

export type TurnState =
  | { kind: 'working'; activity?: Activity }
  | { kind: 'done'; took?: number; at?: number }

/** Agy writes a reply only once complete: say so after this much silence */
const QUIET_AFTER_MS = 60_000

/** a sent message the host has not answered for this long is not "working" */
const STARTING_FOR_MS = 120_000

const parse = (ts?: string) => {
  const ms = ts ? Date.parse(ts) : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * Host status (including the short optimistic overlay) owns the turn line.
 * Pending bubbles only fill the initial gap before any host status arrives;
 * a newer transcript prompt can also bridge a delayed attention hook.
 */
export function turnState({
  messages,
  left,
  busy,
  status,
  statusTs,
  interrupted,
  activity,
  now = Date.now(),
}: {
  messages: Array<Message>
  /** sent, not in the transcript yet */
  left: Array<Pending>
  busy: boolean
  status?: string
  statusTs?: number
  interrupted?: boolean
  activity?: Activity
  now?: number
}): TurnState | null {
  if (busy) return { kind: 'working', activity }
  if (interrupted) return null
  if (status === 'waiting') return null
  if (status === undefined) {
    const sent = left.find(
      (item) =>
        item.state === undefined ||
        item.state === 'sending' ||
        item.state === 'queued',
    )?.at
    if (sent !== undefined && now >= sent && now - sent < SESSION_SEND_TTL_MS)
      return { kind: 'working', activity: { since: sent } }
  }
  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i -= 1)
    if (messages[i]?.role === 'user') {
      lastUser = i
      break
    }
  if (lastUser < 0) return null
  const asked = parse(messages[lastUser]?.ts)
  const after = messages.slice(lastUser + 1)
  if (
    after.length === 0 &&
    asked !== undefined &&
    now - asked < STARTING_FOR_MS &&
    (statusTs === undefined || asked > statusTs)
  )
    return { kind: 'working', activity: { since: asked } }
  if (after.length === 0) return null
  const lastTimed = [...after].reverse().find((message) => message.ts)
  const at = parse(lastTimed?.ts) ?? statusTs
  return {
    kind: 'done',
    took: asked !== undefined && at !== undefined ? at - asked : undefined,
    at,
  }
}

/**
 * The turn line while new messages are still being revealed one by one: a
 * turn the host already calls done stays "working" until its last reply is
 * on screen, so 完成 never shows above text still unfolding. The line itself
 * stays mounted throughout (chat-thread.tsx) — it used to unmount during
 * every reveal, vanishing and replaying its entrance each poll of a running
 * turn: a jitter every second or two, and 运行中 gone mid-turn.
 */
export function revealingTurnState(
  state: TurnState | null,
  revealing: boolean,
): TurnState | null {
  if (!revealing || state?.kind !== 'done') return state
  return { kind: 'working' }
}

/** 13:42 today, 11/23 13:42 another day */
function clock(ms: number) {
  const date = new Date(ms)
  const time = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString([], { month: 'numeric', day: 'numeric' })} ${time}`
}

/**
 * Background shells / monitors beside the turn: the line says how many and
 * opens the same list as the status bar's shell chip. On 完成 they are "still
 * running" — the done mark alone read as "nothing is running" while the
 * session stayed 运行中; mid-turn the count alone, as the terminal keeps its
 * `2 shells` (2026-12-16: it vanished from here whenever a turn started).
 */
function StillRunning({
  tasks,
  working,
}: {
  tasks: Array<BgTask>
  working: boolean
}) {
  const { t } = useLingui()
  const count = tasks.length
  const label = working
    ? t`${count} in background`
    : t`${count} background still running`
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger
        data-testid="turn-background"
        aria-label={label}
        className="-ml-0.5 shrink-0 cursor-pointer rounded text-caption text-status-running outline-none focus-visible:ring-2 focus-visible:ring-brand-running"
      >
        {`· ${label} ›`}
      </PopoverPrimitive.Trigger>
      <PopoverContent
        side="top"
        sideOffset={6}
        className="w-[min(26rem,calc(100vw-2rem))] p-0"
      >
        <BackgroundTasks tasks={tasks} />
      </PopoverContent>
    </PopoverPrimitive.Root>
  )
}

export function TurnLine({
  state,
  background = [],
}: {
  state: TurnState | null
  /** the session's outstanding background tasks */
  background?: Array<BgTask>
}) {
  const { t } = useLingui()
  const working = state?.kind === 'working' ? state : null
  const activity = working?.activity
  const compacting = activity?.compactSince !== undefined
  const from = activity?.compactSince ?? activity?.since
  const now = useNow(working !== null && from !== undefined)
  // enters only when it appears in an open conversation: switching to a
  // running session mounted it with the thread and slid it in alone
  const absentAtMount = useRef(state === null)
  if (!state) return null
  let label: string
  let detail: string
  if (working) {
    label = compacting ? t`Compacting conversation` : t`Working`
    const tokens =
      !compacting && activity?.tokens ? formatTokens(activity.tokens) : ''
    const rate =
      !compacting && activity?.rate
        ? formatTokenRate(activity.rate, activity.rateEstimated)
        : ''
    const silent =
      !compacting && activity?.quietSince ? now - activity.quietSince : 0
    const quiet = silent >= QUIET_AFTER_MS ? formatElapsed(silent) : ''
    detail = [
      from !== undefined ? formatElapsed(Math.max(0, now - from)) : '',
      // before the numbers: a phone cuts the end of this line
      quiet ? t`writing a long reply, nothing new for ${quiet}` : '',
      tokens ? t`↓ ${tokens} tokens` : '',
      rate,
    ]
      .filter(Boolean)
      .join(' · ')
  } else {
    const done = state as Extract<TurnState, { kind: 'done' }>
    const took =
      done.took !== undefined && done.took >= 0 ? formatElapsed(done.took) : ''
    const when = done.at !== undefined ? clock(done.at) : ''
    label = took ? t`Took ${took}` : t`Done`
    detail = when ? t`done ${when}` : ''
  }
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2',
        absentAtMount.current && 'chat-reveal',
      )}
    >
      <div
        role="status"
        aria-label={detail ? `${label} ${detail}` : label}
        data-activity={
          working ? (compacting ? 'compacting' : 'working') : 'done'
        }
        className="flex min-w-0 flex-1 items-center gap-2 px-1 py-0.5"
      >
        <Led
          tone={working ? (compacting ? 'waiting' : 'running') : 'done'}
          size={9}
          className={working ? 'led-running' : undefined}
        />
        <span className="min-w-0 truncate text-caption text-brand-muted">
          <span className={cn(compacting && 'text-status-waiting')}>
            {working ? `${label}…` : label}
          </span>
          {detail ? (
            <span data-live className="ml-1.5 text-brand-label tabular-nums">
              {working ? detail : `· ${detail}`}
            </span>
          ) : null}
        </span>
        {/* outside the truncated text: a phone cuts the numbers, not this */}
        {background.length ? (
          <StillRunning tasks={background} working={working !== null} />
        ) : null}
      </div>
    </div>
  )
}
