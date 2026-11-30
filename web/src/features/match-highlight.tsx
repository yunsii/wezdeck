import type { ReactNode } from 'react'

type MatchPart = { text: string; matched: boolean }

/** Split text into normal and query-matching runs for suggestion rows. */
export function matchParts(text: string, query: string): Array<MatchPart> {
  const needle = query.trim()
  if (!needle) return [{ text, matched: false }]
  const lower = text.toLocaleLowerCase()
  const wanted = needle.toLocaleLowerCase()
  const parts: Array<MatchPart> = []
  let cursor = 0
  while (cursor < text.length) {
    const start = lower.indexOf(wanted, cursor)
    if (start < 0) {
      parts.push({ text: text.slice(cursor), matched: false })
      break
    }
    if (start > cursor)
      parts.push({ text: text.slice(cursor, start), matched: false })
    parts.push({
      text: text.slice(start, start + needle.length),
      matched: true,
    })
    cursor = start + needle.length
  }
  return parts
}

export function MatchHighlight({
  text,
  query,
  className,
}: {
  text: string
  query: string
  className?: string
}): ReactNode {
  return (
    <span className={className}>
      {matchParts(text, query).map((part, index) =>
        part.matched ? (
          <mark
            key={`${index}-${part.text}`}
            className="rounded-sm bg-brand-waiting/30 text-inherit"
          >
            {part.text}
          </mark>
        ) : (
          <span key={`${index}-${part.text}`}>{part.text}</span>
        ),
      )}
    </span>
  )
}
