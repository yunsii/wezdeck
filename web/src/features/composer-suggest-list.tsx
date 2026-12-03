// Floating suggestion list above the session composer for `#` repo ticket
// mentions and host-backed sent-history autocomplete (reuses `.composer-picker`).
import { useLingui } from '@lingui/react/macro'
import { History, ImageIcon, Ticket } from 'lucide-react'

import { Button } from '#/components/ui/button'
import { ComposerPicker } from './composer-picker'
import type { SentSuggestion, TicketSuggestion } from './composer-suggest'
import { MatchHighlight } from './match-highlight'

function compactTime(ms: number) {
  const date = new Date(ms)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString([], { month: 'numeric', day: 'numeric' })
}

export function TicketSuggestList({
  items,
  active,
  query,
  onPick,
}: {
  items: Array<TicketSuggestion>
  active: number
  query: string
  onPick: (item: TicketSuggestion) => void
}) {
  const { t } = useLingui()
  return (
    <ComposerPicker
      id="composer-suggestions"
      label={t`Repo tickets`}
      testId="composer-ticket-suggestions"
      active={active}
    >
      {items.map((item, index) => (
        <Button
          variant="plain"
          size="none"
          key={item.id}
          id={`composer-suggestion-${index}`}
          role="option"
          type="button"
          aria-selected={index === active}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(item)}
          className="grid min-h-10 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-control px-2.5 py-1.5 text-left"
        >
          <Ticket size={14} aria-hidden className="shrink-0 text-brand-muted" />
          <span className="grid min-w-0">
            <span className="truncate text-caption font-medium text-brand-text">
              <MatchHighlight text={item.title} query={query} />
            </span>
            <span className="truncate font-mono text-meta text-brand-label">
              <MatchHighlight text={item.id} query={query} />
            </span>
          </span>
          {item.attachmentsCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-meta text-brand-label">
              <ImageIcon size={12} aria-hidden />
              {item.attachmentsCount}
            </span>
          ) : null}
        </Button>
      ))}
    </ComposerPicker>
  )
}

export function SentSuggestList({
  items,
  active,
  query,
  onPick,
}: {
  items: Array<SentSuggestion>
  active: number
  query: string
  onPick: (item: SentSuggestion) => void
}) {
  const { t } = useLingui()
  return (
    <ComposerPicker
      id="composer-suggestions"
      label={t`Recent sent messages`}
      testId="composer-sent-suggestions"
      active={active}
    >
      {items.map((item, index) => {
        const oneLine = item.text.replace(/\s+/g, ' ').trim()
        const attCount = item.attachments.length
        return (
          <Button
            variant="plain"
            size="none"
            key={item.id}
            id={`composer-suggestion-${index}`}
            role="option"
            type="button"
            aria-selected={index === active}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(item)}
            className="grid min-h-10 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-control px-2.5 py-1.5 text-left"
          >
            <History
              size={13}
              aria-hidden
              className="shrink-0 text-brand-label"
            />
            <span className="truncate text-caption text-brand-text">
              <MatchHighlight text={oneLine} query={query} />
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-meta text-brand-label tabular-nums">
              {attCount > 0 ? (
                <span className="inline-flex items-center gap-0.5">
                  <ImageIcon size={11} aria-hidden />
                  {attCount}
                </span>
              ) : null}
              {active < 0 && index === 0 ? (
                <kbd className="hidden rounded border border-brand-border bg-brand-deck px-1 py-px font-mono text-meta md:inline">
                  Tab
                </kbd>
              ) : (
                <span>{compactTime(item.createdAt)}</span>
              )}
            </span>
          </Button>
        )
      })}
    </ComposerPicker>
  )
}
