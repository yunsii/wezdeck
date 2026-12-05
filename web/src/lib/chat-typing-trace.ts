/** Small, text-free diagnostics retained when the main event ring rolls over. */
export type ChatTypingSummary = {
  at: number
  path: string
  durationMs: number
  messages: number
  inputs: number
  viewportResizes: number
  composerResizes: number
  unpromptedScrolls: number
  maxScrollDeltaPx: number
  maxAnchorShiftPx: number
  unexpectedAnchorShiftPx: number
  frameGaps: number
  maxFrameGapMs: number
  longtasks: number
  maxLongtaskMs: number
  threadLayoutShifts: number
  maxLayoutShift: number
  holdCorrections: number
  maxHoldDeltaPx: number
  maxHoldFrameGapMs: number
}

const KEY = 'wezdeck.chat-typing-anomalies'
const MAX_RECENT = 8
const MAX_AGE_MS = 24 * 60 * 60_000
let current: ChatTypingSummary | null = null
let recent: Array<ChatTypingSummary> | null = null

function stored() {
  if (recent) {
    recent = recent.filter((item) => Date.now() - item.at < MAX_AGE_MS)
    return recent
  }
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    recent = Array.isArray(parsed)
      ? parsed
          .filter(
            (item): item is ChatTypingSummary =>
              typeof item === 'object' &&
              item !== null &&
              typeof item.at === 'number' &&
              Date.now() - item.at < MAX_AGE_MS &&
              typeof item.path === 'string' &&
              item.path.startsWith('/') &&
              !/[?#]/.test(item.path),
          )
          .slice(0, MAX_RECENT)
      : []
  } catch {
    recent = []
  }
  return recent
}

export function setChatTypingCurrent(value: ChatTypingSummary | null) {
  current = value
}

// Per-event detail while the composer is typed in: what the IME was doing
// when the thread moved (a phone saw it flash while composing Chinese,
// 2026-12-05; the summary only counted it). Capped per typing run so the
// event ring keeps the rest.
const MAX_DETAILS = 20
let details = 0
let composing = false
let lastInputAt = 0
let lastCompositionAt = 0

export function startChatTypingDetail() {
  details = 0
  composing = false
  lastInputAt = 0
  lastCompositionAt = 0
}

export function noteChatTypingInput(kind: 'input' | 'compose' | 'end') {
  const now = performance.now()
  if (kind === 'input') lastInputAt = now
  else {
    lastCompositionAt = now
    composing = kind === 'compose'
  }
}

/** context for one detail event, or null when not typing / over the cap */
export function takeChatTypingDetail(): Record<string, unknown> | null {
  if (!current || details >= MAX_DETAILS) return null
  details += 1
  const now = performance.now()
  const since = (at: number) => (at ? Math.round(now - at) : null)
  return {
    composing,
    sinceInputMs: since(lastInputAt),
    sinceComposeMs: since(lastCompositionAt),
  }
}

export function recordChatHoldResult(result: {
  corrections: number
  maxDeltaPx: number
  maxFrameGapMs: number
}) {
  if (!current) return
  current.holdCorrections += result.corrections
  current.maxHoldDeltaPx = Math.max(current.maxHoldDeltaPx, result.maxDeltaPx)
  current.maxHoldFrameGapMs = Math.max(
    current.maxHoldFrameGapMs,
    result.maxFrameGapMs,
  )
}

export function recordChatTypingLongtask(ms: number) {
  if (!current) return
  current.longtasks += 1
  current.maxLongtaskMs = Math.max(current.maxLongtaskMs, ms)
}

export function recordChatTypingLayoutShift(
  value: number,
  inThread: () => boolean,
) {
  if (!current || value < 0.001) return
  if (!inThread()) return
  current.threadLayoutShifts += 1
  current.maxLayoutShift = Math.max(
    current.maxLayoutShift,
    Math.round(value * 10_000) / 10_000,
  )
}

export function finishChatTyping(summary: ChatTypingSummary) {
  current = null
  const anomaly =
    summary.unpromptedScrolls > 0 ||
    summary.unexpectedAnchorShiftPx >= 4 ||
    summary.maxHoldDeltaPx >= 4 ||
    summary.frameGaps > 0 ||
    summary.threadLayoutShifts > 0
  if (!anomaly) return
  recent = [summary, ...stored()].slice(0, MAX_RECENT)
  try {
    localStorage.setItem(KEY, JSON.stringify(recent))
  } catch {
    // The in-memory snapshot remains available when storage is blocked.
  }
}

export function chatTypingSnapshot() {
  return {
    current: current
      ? { ...current, durationMs: Math.max(0, Date.now() - current.at) }
      : null,
    recent: stored(),
  }
}
