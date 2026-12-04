import { useLingui } from '@lingui/react/macro'
import { Check, Tags } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import type { SessionCard } from './session-card'
import { UserTag, useTagColors } from './session-tag-colors'

const key = 'wezdeck.session-tag-filter'

export function useSessionTagFilter() {
  const [selected, setSelected] = useState('')
  useEffect(() => {
    try {
      setSelected(localStorage.getItem(key) ?? '')
    } catch {
      // Storage can be unavailable in private browsing; filtering still works.
    }
  }, [])
  const select = (tag: string) => {
    setSelected(tag)
    try {
      if (tag) localStorage.setItem(key, tag)
      else localStorage.removeItem(key)
    } catch {
      // Keep the in-memory selection for this page.
    }
  }
  return { selected, select }
}

export function SessionTagFilter({
  rows,
  selected,
  onSelect,
}: {
  rows: SessionCard[]
  selected: string
  onSelect: (tag: string) => void
}) {
  const { t } = useLingui()
  const colors = useTagColors()
  const [open, setOpen] = useState(false)
  const counts = new Map<string, number>()
  for (const row of rows) {
    if (row.ticket_id) continue
    for (const tag of row.tags ?? [])
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  const options = [...counts].sort(([a], [b]) => a.localeCompare(b))
  const choose = (tag: string) => {
    onSelect(tag)
    setOpen(false)
  }
  return (
    <>
      <Button
        variant="plain"
        size="none"
        type="button"
        data-testid="session-tag-filter"
        aria-label={selected ? t`Filter: ${selected}` : t`Filter by tag`}
        title={selected ? t`Filter: ${selected}` : t`Filter by tag`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="relative flex size-9 shrink-0 items-center justify-center rounded-control text-brand-muted hover:bg-brand-soft hover:text-brand-text"
      >
        <Tags size={17} aria-hidden />
        {selected ? (
          <span className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-brand-running" />
        ) : null}
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title={t`Filter by tag`}>
        <div className="grid gap-1 px-3 pb-4">
          <Button
            type="button"
            variant="plain"
            size="none"
            onClick={() => choose('')}
            className="flex min-h-11 items-center justify-between rounded-md px-3 text-left text-body text-brand-text hover:bg-brand-soft"
          >
            {t`All sessions`}
            {!selected ? <Check size={16} aria-hidden /> : null}
          </Button>
          {options.map(([tag, count]) => (
            <Button
              key={tag}
              type="button"
              variant="plain"
              size="none"
              onClick={() => choose(tag)}
              className="flex min-h-11 items-center gap-2 rounded-md px-3 text-left text-body text-brand-text hover:bg-brand-soft"
            >
              <span className="flex min-w-0 flex-1">
                <UserTag tag={tag} color={colors[tag]} className="py-0.5" />
              </span>
              <span className="text-meta text-brand-label tabular-nums">
                {count}
              </span>
              <span className="flex size-4 items-center justify-center">
                {selected === tag ? <Check size={16} aria-hidden /> : null}
              </span>
            </Button>
          ))}
        </div>
      </Sheet>
    </>
  )
}
