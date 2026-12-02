// IM list timestamps: today = clock, yesterday / weekday / M/D — not relative ago.

const DAY_MS = 86_400_000

function startOfLocalDay(ms: number) {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * Compact chat-list time. Labels for yesterday / weekdays come from the
 * caller (i18n); this only picks which bucket and formats clock / date.
 */
export function chatTimeBucket(
  ms: number,
  now = Date.now(),
): 'today' | 'yesterday' | 'weekday' | 'date' {
  const day = startOfLocalDay(ms)
  const today = startOfLocalDay(now)
  const diff = today - day
  if (diff === 0) return 'today'
  if (diff === DAY_MS) return 'yesterday'
  if (diff > 0 && diff < 7 * DAY_MS) return 'weekday'
  return 'date'
}

// One Intl.DateTimeFormat per locale and shape: toLocale*String with
// options builds a new formatter on every call, and the session list formats
// one per row — 89 ms of a 4x-throttled switch to 会话 (2026-12-03).
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(locale: string, shape: 'clock' | 'weekday' | 'date') {
  const key = `${locale}|${shape}`
  let format = formatters.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(
      locale,
      shape === 'clock'
        ? { hour: '2-digit', minute: '2-digit' }
        : shape === 'weekday'
          ? { weekday: 'short' }
          : { month: 'numeric', day: 'numeric' },
    )
    formatters.set(key, format)
  }
  return format
}

export function formatChatClock(ms: number, locale: string) {
  return formatter(locale, 'clock').format(ms)
}

export function formatChatWeekday(ms: number, locale: string) {
  return formatter(locale, 'weekday').format(ms)
}

export function formatChatDate(ms: number, locale: string) {
  return formatter(locale, 'date').format(ms)
}
