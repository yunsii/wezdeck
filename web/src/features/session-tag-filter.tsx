// The list title bar's tag panel (🏷): filter and manage in one list
// (docs/web-ux.md §6). A row filters by its tag; its ⋯ (or a right-click /
// long-press on the row) opens that tag's colour, rename and delete, which
// apply to every session. 系统 holds the host's own markers (可升级 / 升级失败,
// session-card `upgrade`): filter only — they are states, not user tags.
// A session's own tags are picked in its row menu (session-tags-editor.tsx).
import { useLingui } from '@lingui/react/macro'
import { Check, MoreHorizontal, Tags } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Sheet } from '#/components/ui/sheet'
import { cn } from '#/lib/utils'
import type { SessionCard } from './session-card'
import {
  TagColorPicker,
  UserTag,
  useManageTag,
  useSetTagColor,
  useTagColors,
} from './session-tag-colors'

const key = 'wezdeck.session-tag-filter'

/** the host's markers, filterable beside the user tags */
const SYSTEM = {
  'system:upgrade': (row: SessionCard) =>
    Boolean(row.upgrade && !row.upgrade.failed),
  'system:upgrade-failed': (row: SessionCard) => Boolean(row.upgrade?.failed),
} as const
type SystemTag = keyof typeof SYSTEM

const isSystem = (tag: string): tag is SystemTag => tag in SYSTEM

/** the row passes the panel's filter (a user tag or a system marker) */
export function rowHasTag(row: SessionCard, tag: string) {
  return isSystem(tag) ? SYSTEM[tag](row) : Boolean(row.tags?.includes(tag))
}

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

export function SessionTagPanel({
  rows,
  selected,
  onSelect,
}: {
  rows: SessionCard[]
  selected: string
  onSelect: (tag: string) => void
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [managing, setManaging] = useState<string | null>(null)
  const counts = new Map<string, number>()
  const system = new Map<SystemTag, number>()
  for (const row of rows) {
    if (row.ticket_id) continue
    for (const tag of row.tags ?? [])
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    for (const tag of Object.keys(SYSTEM) as SystemTag[])
      if (SYSTEM[tag](row)) system.set(tag, (system.get(tag) ?? 0) + 1)
  }
  const options = [...counts].sort(([a], [b]) => a.localeCompare(b))
  const systemNames: Record<SystemTag, string> = {
    'system:upgrade': t`Update pending`,
    'system:upgrade-failed': t`Update failed`,
  }
  const label = isSystem(selected) ? systemNames[selected] : selected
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
        aria-label={selected ? t`Tags · filter: ${label}` : t`Tags`}
        title={selected ? t`Tags · filter: ${label}` : t`Tags`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="relative flex size-9 shrink-0 items-center justify-center rounded-control text-brand-muted hover:bg-brand-soft hover:text-brand-text"
      >
        <Tags size={17} aria-hidden />
        {selected ? (
          <span className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-brand-running" />
        ) : null}
      </Button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setManaging(null)
        }}
        title={t`Tags`}
      >
        <div className="grid gap-3 px-3 pb-4" data-testid="session-tag-panel">
          <PanelRow
            selected={!selected}
            onClick={() => choose('')}
            label={t`All sessions`}
          />
          {options.length ? (
            <section className="grid gap-0.5">
              <h3 className="px-3 text-meta text-brand-label">{t`My tags`}</h3>
              {options.map(([tag, count]) => (
                <ManagedTag
                  key={tag}
                  tag={tag}
                  count={count}
                  selected={selected === tag}
                  open={managing === tag}
                  onToggle={() => setManaging(managing === tag ? null : tag)}
                  onChoose={() => choose(tag)}
                  onRenamed={(to) => {
                    setManaging(null)
                    if (selected === tag) onSelect(to)
                  }}
                  onDeleted={() => {
                    setManaging(null)
                    if (selected === tag) onSelect('')
                  }}
                />
              ))}
            </section>
          ) : (
            <p className="px-3 text-meta text-brand-label">
              {t`No tags yet: add them from a session's menu.`}
            </p>
          )}
          {system.size ? (
            <section className="grid gap-0.5">
              <h3 className="px-3 text-meta text-brand-label">{t`System markers`}</h3>
              {[...system].map(([tag, count]) => (
                // the ⋯ column stays empty: counts line up with 我的标签
                <div key={tag} className="flex items-center gap-1">
                  <PanelRow
                    selected={selected === tag}
                    onClick={() => choose(tag)}
                    label={
                      <span
                        data-system-tag={tag}
                        data-color={
                          tag === 'system:upgrade-failed' ? 'red' : undefined
                        }
                        className="session-tag"
                      >
                        {systemNames[tag]}
                      </span>
                    }
                    count={count}
                  />
                  <span aria-hidden className="size-11 shrink-0" />
                </div>
              ))}
            </section>
          ) : null}
        </div>
      </Sheet>
    </>
  )
}

/** one filter row: label, count, the check when it filters */
function PanelRow({
  selected,
  onClick,
  label,
  count,
  onContextMenu,
}: {
  selected: boolean
  onClick: () => void
  label: React.ReactNode
  count?: number
  onContextMenu?: (event: React.MouseEvent) => void
}) {
  return (
    <Button
      type="button"
      variant="plain"
      size="none"
      aria-pressed={selected}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className="list-row flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-control px-3 text-left text-body text-brand-text"
    >
      <span className="flex min-w-0 flex-1">{label}</span>
      {count !== undefined ? (
        <span className="text-meta text-brand-label tabular-nums">{count}</span>
      ) : null}
      <span className="flex size-4 items-center justify-center">
        {selected ? <Check size={16} aria-hidden /> : null}
      </span>
    </Button>
  )
}

/** a user tag: filter row + ⋯ opening its colour, rename and delete */
function ManagedTag({
  tag,
  count,
  selected,
  open,
  onToggle,
  onChoose,
  onRenamed,
  onDeleted,
}: {
  tag: string
  count: number
  selected: boolean
  open: boolean
  onToggle: () => void
  onChoose: () => void
  onRenamed: (to: string) => void
  onDeleted: () => void
}) {
  const { t } = useLingui()
  const colors = useTagColors()
  const setColor = useSetTagColor()
  const manage = useManageTag()
  const [name, setName] = useState(tag)
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    setName(tag)
    setConfirming(false)
  }, [tag, open])
  const rename = () => {
    const to = name.trim()
    if (!to || to === tag) return
    manage.mutate({ tag, action: 'rename', to })
    onRenamed(to)
  }
  return (
    <div data-managed-tag={tag} className="grid">
      <div className="flex items-center gap-1">
        <PanelRow
          selected={selected}
          onClick={onChoose}
          onContextMenu={(event) => {
            event.preventDefault()
            onToggle()
          }}
          label={<UserTag tag={tag} color={colors[tag]} className="py-0.5" />}
          count={count}
        />
        <Button
          type="button"
          variant="plain"
          size="none"
          aria-expanded={open}
          aria-label={t`Manage ${tag}`}
          title={t`Manage ${tag}`}
          onClick={onToggle}
          className={cn(
            'flex size-11 shrink-0 items-center justify-center rounded-control text-brand-muted hover:bg-brand-soft',
            open && 'bg-brand-soft text-brand-text',
          )}
        >
          <MoreHorizontal size={18} aria-hidden />
        </Button>
      </div>
      {open ? (
        <div className="grid gap-3 rounded-card bg-brand-surface p-3">
          <TagColorPicker
            tag={tag}
            color={colors[tag]}
            onPick={(color) => setColor.mutate({ tag, color })}
          />
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              rename()
            }}
          >
            <Input
              value={name}
              maxLength={24}
              aria-label={t`Rename ${tag}`}
              onChange={(event) => setName(event.target.value)}
              className="h-9 min-w-0 flex-1"
            />
            <Button
              type="submit"
              variant="outline"
              disabled={!name.trim() || name.trim() === tag}
            >
              {t`Rename`}
            </Button>
          </form>
          <Button
            type="button"
            variant="plain"
            onClick={() => {
              if (!confirming) return setConfirming(true)
              manage.mutate({ tag, action: 'delete' })
              onDeleted()
            }}
            className="justify-self-start text-brand-error"
          >
            {confirming ? t`Remove from ${count} session(s)?` : t`Delete tag`}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
