// The conversation on a phone: Markdown replies, one collapsed line per run
// of tool calls, and motion only where something just happened — messages
// that arrive after the page opened slide in and a new reply writes itself
// word by word, each word blurring in; nothing animates under
// prefers-reduced-motion.
import { useLingui } from '@lingui/react/macro'
import type { CSSProperties } from 'react'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { SentAttachments } from './chat-attachments'
import { PendingBubbles } from './chat-pending'
import type { Pending } from './chat-pending'
import type { DeliveryPolicy } from './session-delivery-options'
import {
  LOST_AFTER_MS,
  collectSettledIndices,
  holdDeparted,
  settle,
  settleMatches,
} from './chat-settle'
import { TurnLine, revealingTurnState, turnState } from './chat-turn'
import type { BgTask } from './session-background'
import type { Activity } from './chat-turn'
import { cn } from '#/lib/utils'
import { trace } from '#/lib/client-trace'
import { CopyableBlock } from './chat-copy'
import { ChatMarkdown } from './chat-markdown'
import { useStream } from './chat-stream'
import { useDrawnThread } from './chat-streaming-reply'
import type { StreamingReply } from './chat-streaming-reply'
import { SmoothGrow } from './chat-grow'
import { catchUp, useCatchUpSignal } from './chat-catchup'
import { estimateItemHeight } from './chat-height'
import { nextBaseline } from './chat-landing'
import { useProgressiveFloor } from './chat-progressive'
import { SessionIdContext, TranscriptImages } from './chat-images'
import {
  ToolGroup,
  canBackground,
  currentTools,
  latestSteps,
} from './chat-tools'
import type { BackgroundAction } from './chat-tools'
import { Disclosure } from '#/components/ui/disclosure'
import {
  ApiErrorRow,
  SlashCommandRow,
  TaskEventRow,
  ThoughtRow,
} from './chat-command'
import { ArtifactCard } from './host-file-context'

export type { Pending }

function chatMarkerProps(
  ref: React.RefObject<HTMLSpanElement | null>,
  reveal: number,
  start: number,
  end: number,
  pending: boolean,
) {
  return {
    ref,
    hidden: true,
    'data-chat-reveal': reveal,
    'data-chat-start': start,
    'data-chat-end': end,
    'data-chat-backfill-pending': pending ? '' : undefined,
  }
}

export type Message = {
  /** system + kind "compact": context compaction marker (text = auto | manual, body = summary) */
  role: 'user' | 'assistant' | 'tool' | 'system'
  text: string
  ts?: string
  tool?: string
  body?: string
  result?: string
  file?: string
  added?: number
  removed?: number
  /** the call went out and its result has not come back yet */
  pending?: boolean
  /** the call asked to run in the background (run_in_background) */
  background?: boolean
  /** shared tool kind: command | read | edit | write | search | task | todo | web | ask | other */
  kind?: string
  /** refs to images embedded in the transcript (session.image) */
  images?: Array<string>
}

/**
 * Memoised: a poll that appends a message leaves the others alone — merged
 * messages keep their identity, so a settled bubble skips its markdown parse.
 */
const Bubble = memo(function BubbleView({
  message,
  at,
  fresh,
  stream,
  rush = false,
  settles = false,
  onShown,
}: {
  message: Message
  /** absolute transcript index; marks the user's messages for StickyPrompt */
  at: number
  fresh: boolean
  /** replaces a faded queued bubble: solidify in place, no slide-in */
  settles?: boolean
  /** this is the reply being streamed in right now */
  stream: boolean
  /** messages are queued behind this one: stream faster to catch up */
  rush?: boolean
  onShown?: () => void
}) {
  const mine = message.role === 'user'
  const live = useStream(message.text, stream && !mine, onShown, rush)
  // decided once at mount: a later render (the queued bubble gone from the
  // list, a poll) must not swap the class and replay an entrance
  const [entry] = useState(() =>
    settles ? 'chat-settle' : fresh ? 'chat-reveal' : '',
  )
  useEffect(() => {
    if (stream && mine) onShown?.()
  }, [stream, mine, onShown])
  return (
    <div className={cn('grid min-w-0', entry)}>
      {/* full width; who wrote it is told by the background alone */}
      <CopyableBlock
        range={!mine}
        data-user-at={mine ? at : undefined}
        className={cn(
          'min-w-0 rounded-card px-3.5 py-2.5',
          mine
            ? 'message-user bg-(--message-user-bg) text-body leading-relaxed break-words whitespace-pre-wrap text-(color:--message-user-text)'
            : 'message-agent bg-(--message-agent-bg) text-(color:--message-agent-text)',
        )}
      >
        {mine ? (
          <>
            <SentAttachments text={message.text} />
            <TranscriptImages refs={message.images} />
          </>
        ) : (
          <ChatMarkdown text={live.text} streaming={live.streaming} />
        )}
      </CopyableBlock>
    </div>
  )
})

export type Item =
  | { kind: 'message'; message: Message; index: number }
  | {
      kind: 'tools'
      tools: Array<Message>
      /** the calls to show, when some of `tools` are outdated (currentTools) */
      rows?: Array<Message>
      index: number
    }

/**
 * A run of tool calls can grow after it was revealed (the agent is still
 * calling tools); a cursor left inside it would match no item and stall the
 * thread until the page reopens. Move such a cursor to the end of the run.
 */
export function settleCursor(
  items: Array<Item>,
  start: number,
  cursor: number,
) {
  for (const item of items) {
    if (item.kind !== 'tools') continue
    const from = start + item.index
    const to = from + item.tools.length
    if (from < cursor && cursor < to) return to
  }
  return cursor
}

function useChatRenderTrace(
  id: string | undefined,
  shown: number,
  total: number,
  pending: number,
) {
  useEffect(() => {
    if (id) trace('chat-render', { id, shown, total, pending })
  }, [id, shown, total, pending])
}

/**
 * The agent waits on a foreground command or subagent: the newest message is
 * a call Ctrl+B can move to the background (chat-tools canBackground). That
 * call's own row then offers 转到后台.
 */
export function foregroundCall(messages: Array<Message>) {
  const last = messages.at(-1)
  return Boolean(last && canBackground(last))
}

/** Consecutive tool calls collapse into one expandable line. */
export function group(messages: Array<Message>) {
  const out: Array<Item> = []
  messages.forEach((message, index) => {
    const last = out.at(-1)
    if (message.role === 'tool') {
      if (last?.kind === 'tools') last.tools.push(message)
      else out.push({ kind: 'tools', tools: [message], index })
    } else out.push({ kind: 'message', message, index })
  })
  const steps = latestSteps(messages)
  if (steps)
    for (const item of out)
      if (item.kind === 'tools') item.rows = currentTools(item.tools, steps)
  return out
}

type ChatTurnStatus = {
  /** the entry's status and its last change (ms), for the turn line */
  status?: string
  statusTs?: number
  interrupted?: boolean
  /** background tasks still running after the turn (session-background.tsx) */
  background?: Array<BgTask>
}

/**
 * The queued bubbles to draw, and the transcript lines that settle one.
 * Matches against the previous frame's shown bubbles too: when the host
 * drops a bubble from its outbox in the poll that adds its line, the line
 * still plays `chat-settle`, and the bubble stays until the line is
 * revealed (`holdDeparted`).
 */
function useShownPending(
  queue: { left: Array<Pending>; took: ReadonlySet<number> },
  pending: Array<Pending>,
  messages: Array<Message>,
  revealedMessages: Array<Message>,
  start: number,
  busy: boolean,
) {
  const prevShownPending = useRef<Array<Pending>>([])
  const settledAt = collectSettledIndices(
    queue.took,
    prevShownPending.current,
    pending,
    revealedMessages,
    start,
    busy,
  )
  const shownPending = [
    ...queue.left,
    ...holdDeparted(
      prevShownPending.current,
      pending,
      messages,
      revealedMessages,
      start,
      busy,
    ),
  ].sort((a, b) => a.at - b.at)
  useLayoutEffect(() => {
    prevShownPending.current = shownPending.filter(
      (item) => item.state !== 'failed',
    )
  })
  return { settledAt, shownPending }
}

export function ChatThread({
  messages,
  start,
  busy,
  activity,
  pending = [],
  status,
  statusTs,
  interrupted,
  background,
  onBackground,
  onResend,
  onEdit,
  onTicket,
  onDismiss,
  onTimingChange,
  sessionId = '',
  syncing = false,
  streaming,
}: {
  streaming?: StreamingReply
  /** a lost / failed bubble: send it again / edit in composer / turn into ticket / drop it */
  onResend?: (item: Pending) => void
  onEdit?: (item: Pending) => void
  onTicket?: (item: Pending) => void
  onDismiss?: (item: Pending) => void
  onTimingChange?: (item: Pending, policy: DeliveryPolicy) => void
  /** Claude, writable: Ctrl+B into the pane (shown while a foreground call runs) */
  onBackground?: BackgroundAction
  messages: Array<Message>
  /** sent from the phone (unsettled): settled here against what is shown */
  pending?: Array<Pending>
  /** the TUI status line while busy (compacting, elapsed, tokens) */
  activity?: Activity
  /** resolves transcript image refs (session.image) */
  sessionId?: string
  /** true while the first post-mount fetch is catching up from cached data */
  syncing?: boolean
  /** absolute index of messages[0] in the whole transcript (pagination) */
  start: number
  busy: boolean
} & ChatTurnStatus) {
  // Initial messages, including a stale IndexedDB cache's first refresh,
  // render still. Later messages reveal one at a time through `cursor`.
  const { shown, end, held } = useDrawnThread(messages, start, streaming)
  const baseline = useRef<number | null>(null)
  const wasSyncing = useRef(syncing)
  const [cursor, setCursor] = useState<number | null>(null)
  baseline.current = nextBaseline(
    baseline.current,
    end,
    shown.length,
    syncing,
    wasSyncing.current,
  )
  useLayoutEffect(() => {
    wasSyncing.current = syncing
  }, [syncing])
  const items = useMemo(() => group(shown), [shown])
  // the first message not shown yet; a backlog (page was hidden, phone
  // locked) shows all but its newest reply at once (chat-catchup.ts)
  const from = cursor === null ? (baseline.current ?? end) : cursor
  const caught = catchUp(items, start, from)
  const effective = settleCursor(items, start, caught)
  const skippedFrom = caught > from ? from : null
  useCatchUpSignal(skippedFrom)
  // shown at once by a catch-up: no entrance, they were not watched arriving
  const skipped = (at: number) =>
    skippedFrom !== null && at >= skippedFrom && at < effective
  const advance = useCallback(
    (to: number) => setCursor((current) => Math.max(current ?? 0, to)),
    [],
  )
  const isFresh = (index: number) =>
    baseline.current !== null && start + index >= baseline.current
  // settle against the revealed messages only: the faded bubble stays
  // until its normal bubble is on screen, not while an earlier reply is
  // still unfolding — and that bubble then solidifies in its place.
  // Also match against the previous frame's visible pending bubbles so when
  // the host reconciles/drops `data.outbox` in the exact same poll that adds
  // the user message to `messages`, the new Bubble still plays `chat-settle`
  // (0.55 → 1) instead of entering again under `chat-reveal`'s veil.
  const revealedMessages = messages.slice(0, Math.max(0, effective - start + 1))
  const queue = settleMatches(pending, revealedMessages, start, busy)
  const { settledAt, shownPending } = useShownPending(
    queue,
    pending,
    messages,
    revealedMessages,
    start,
    busy,
  )
  useChatRenderTrace(sessionId, effective, end, shownPending.length)
  // items waiting behind the one streaming now: two or more → catch up
  const queued = items.filter((item) => start + item.index > effective).length
  const { floor, initialPageStart, top } = useProgressiveFloor(items, start)
  const renderItem = (item: Item, position: number, at: number) => {
    const stream = at === effective
    if (item.kind === 'tools') {
      const hasPendingCall = item.tools.some((tool) => tool.pending)
      const live = busy && position === items.length - 1 && hasPendingCall
      return (
        <ToolGroup
          key={`t${at}`}
          tools={item.rows ?? item.tools}
          fresh={isFresh(item.index) && !skipped(at)}
          stream={stream}
          live={live}
          onBackground={
            live && foregroundCall(item.tools) ? onBackground : undefined
          }
          onShown={stream ? () => advance(at + item.tools.length) : undefined}
        />
      )
    }
    if (item.message.role === 'system') {
      if (item.message.kind === 'slash')
        return (
          <SlashCommandRow
            key={`m${at}`}
            message={item.message}
            onShown={stream ? () => advance(at + 1) : undefined}
          />
        )
      if (item.message.kind === 'task')
        return (
          <TaskEventRow
            key={`m${at}`}
            message={item.message}
            onShown={stream ? () => advance(at + 1) : undefined}
          />
        )
      if (item.message.kind === 'error')
        return (
          <ApiErrorRow
            key={`m${at}`}
            message={item.message}
            onShown={stream ? () => advance(at + 1) : undefined}
          />
        )
      if (item.message.kind === 'thought')
        return (
          <ThoughtRow
            key={`m${at}`}
            message={item.message}
            onShown={stream ? () => advance(at + 1) : undefined}
          />
        )
      if (item.message.kind === 'artifact')
        return (
          <ArtifactCard
            key={`m${at}`}
            message={item.message}
            onShown={stream ? () => advance(at + 1) : undefined}
          />
        )
      return (
        <CompactDivider
          key={`m${at}`}
          message={item.message}
          onShown={stream ? () => advance(at + 1) : undefined}
        />
      )
    }
    return (
      <Bubble
        key={`m${at}`}
        message={item.message}
        at={at}
        fresh={isFresh(item.index) && !skipped(at)}
        stream={stream}
        rush={queued >= 2}
        settles={settledAt.has(at)}
        onShown={stream && at !== held ? () => advance(at + 1) : undefined}
      />
    )
  }
  return (
    <SessionIdContext.Provider value={sessionId}>
      {/* Reveal and page markers for diagnostics and preload coordination. */}
      <span
        {...chatMarkerProps(top, effective, start, end, floor !== -Infinity)}
      />
      <SmoothGrow
        active={busy || effective < end}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
      >
        {items.map((item, position) => {
          const at = start + item.index
          if (at > effective || at < floor) return null
          return (
            // A block lets old off-screen messages skip layout and paint.
            <div
              key={`${item.kind}${at}`}
              data-msg={at}
              data-role={item.kind === 'tools' ? 'tool' : item.message.role}
              // still mounted: the reveal cursor steps over it
              hidden={item.kind === 'tools' && item.rows?.length === 0}
              className={cn('chat-item', at >= initialPageStart && 'seeded')}
              style={
                {
                  '--chat-item-est': `${estimateItemHeight(item)}px`,
                } as CSSProperties
              }
            >
              {renderItem(item, position, at)}
            </div>
          )
        })}
      </SmoothGrow>
      {/* below the easing box, like the turn line: a message landing above
          a queued bubble grows the box while the bubble stays put. Inside
          it, the bubble was pushed under the box's clip and carried back
          (+29 px and back over 220 ms per tool call, 2026-12-02) */}
      <PendingBubbles
        pending={shownPending}
        onResend={onResend}
        onEdit={onEdit}
        onTicket={onTicket}
        onDismiss={onDismiss}
        onTimingChange={onTimingChange}
      />
      {/* last: the turn line says what the agent does now (working, or
          how long the last turn took), below everything in the thread —
          queued messages included. One element in one place, its text
          changing: it used to appear and vanish with each turn */}
      {/* always mounted (revealingTurnState): it dropped out during reveals */}
      <TurnLine
        state={revealingTurnState(
          turnState({
            messages,
            left: queue.left,
            busy,
            status,
            statusTs,
            interrupted,
            activity,
          }),
          effective < end,
        )}
        background={background}
      />
    </SessionIdContext.Provider>
  )
}

/**
 * Context compaction: everything above was summarised for the agent. The
 * summary it continues from is one tap away; earlier history is still in the
 * transcript (the page stops loading there unless asked).
 */
function CompactDivider({
  message,
  onShown,
}: {
  message: Message
  /** the reveal cursor sits here: nothing to animate, move on */
  onShown?: () => void
}) {
  const { t } = useLingui()
  useEffect(() => {
    onShown?.()
  }, [onShown])
  if (message.kind !== 'compact') return null
  const when = message.ts
    ? new Date(message.ts).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : ''
  const label =
    message.text === 'manual'
      ? t`Context compacted (/compact)`
      : t`Context compacted automatically`
  return (
    <Disclosure
      className="py-1"
      data-testid="compact-divider"
      chevron={false}
      triggerClassName="text-meta text-brand-label"
      title={
        <>
          <span className="h-px flex-1 bg-brand-edge" />
          <span>
            {label}
            {when ? ` ${when}` : ''}
            {message.body ? (
              <span className="ml-1 underline-offset-2 group-data-[panel-open]:hidden">
                {t`· summary`}
              </span>
            ) : null}
          </span>
          <span className="h-px flex-1 bg-brand-edge" />
        </>
      }
    >
      {message.body ? (
        <p className="mt-2 max-h-72 overflow-y-auto rounded-card bg-brand-surface px-3 py-2 text-caption leading-relaxed whitespace-pre-wrap text-brand-muted">
          {message.body}
        </p>
      ) : null}
    </Disclosure>
  )
}

export { LOST_AFTER_MS, collectSettledIndices, settle, settleMatches }
