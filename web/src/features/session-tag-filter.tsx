// The list title bar's tag panel (🏷): filter and manage in one list
// (docs/web-ux.md §6). A row filters by its tag (the filtering row in the
// solid selection fill); its pencil (or a right-click / long-press on the
// row) opens that tag's colour, rename and delete, which
// apply to every session. 系统 holds the host's own markers (可升级 / 升级失败,
// session-card `upgrade`): filter only — they are states, not user tags.
// A session's own tags are picked in its row menu (session-tags-editor.tsx).
import { useLingui } from '@lingui/react/macro'
import { Inbox, Pencil, Tags } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { SettingRow } from '#/components/ui/setting-row'
import { Switch } from '#/components/ui/switch'
import { Sheet } from '#/components/ui/sheet'
import type { SessionCard } from './session-card'
import {
  TagColorPicker,
  UserTag,
  useInboxTags,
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

/** the list bar's tag button (the panel's trigger; also 交互调试 ›
 * 界面规范组件): a dot while a filter is on */
export function TagFilterTrigger({
  filter,
  onOpen,
}: {
  /** the filtering tag's name; empty when none */
  filter: string
  onOpen: () => void
}) {
  const { t } = useLingui()
  // `label`: the catalog's message names it so
  const label = filter
  return (
    <Button
      variant="plain"
      size="none"
      type="button"
      data-testid="session-tag-filter"
      aria-label={label ? t`Tags · filter: ${label}` : t`Tags`}
      title={label ? t`Tags · filter: ${label}` : t`Tags`}
      aria-haspopup="dialog"
      onClick={onOpen}
      className="relative flex size-9 shrink-0 items-center justify-center rounded-control text-brand-muted hover:bg-brand-soft hover:text-brand-text"
    >
      <Tags size={17} aria-hidden />
      {filter ? (
        <span className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-brand-running" />
      ) : null}
    </Button>
  )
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
  // the tag whose 编辑标签 page is open (a step inside the sheet)
  const [editing, setEditing] = useState<string | null>(null)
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
      <TagFilterTrigger
        filter={selected ? label : ''}
        onOpen={() => setOpen(true)}
      />
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setEditing(null)
        }}
        title={editing ? t`Edit tag` : t`Tags`}
        onBack={editing ? () => setEditing(null) : undefined}
        step={
          editing
            ? { key: `edit:${editing}`, depth: 1 }
            : { key: 'list', depth: 0 }
        }
        actions={
          editing ? (
            <Button type="submit" form={editFormId} variant="solid" size="sm">
              {t({ message: 'Done', context: 'action' })}
            </Button>
          ) : undefined
        }
        write={Boolean(editing)}
      >
        {editing ? (
          <TagEditPage
            key={editing}
            tag={editing}
            count={counts.get(editing) ?? 0}
            known={options.map(([tag]) => tag)}
            onDone={(to) => {
              setEditing(null)
              if (selected === editing) onSelect(to)
            }}
          />
        ) : (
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
                  <TagRow
                    key={tag}
                    tag={tag}
                    count={count}
                    selected={selected === tag}
                    onChoose={() => choose(tag)}
                    onEdit={() => setEditing(tag)}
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
                  <PanelRow
                    key={tag}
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
                    // no pencil: counts line up with 我的标签
                    trailing={<span aria-hidden className="size-11 shrink-0" />}
                  />
                ))}
              </section>
            ) : null}
          </div>
        )}
      </Sheet>
    </>
  )
}

/** one filter row (docs/web-ux.md §3): the filtering one in the solid
 * selection fill, hover and press tinted (`.list-row`); `trailing` (the
 * pencil) sits inside the row, so the fill reaches the edge */
function PanelRow({
  selected,
  onClick,
  label,
  count,
  onContextMenu,
  trailing,
}: {
  selected: boolean
  onClick: () => void
  label: React.ReactNode
  count?: number
  onContextMenu?: (event: React.MouseEvent) => void
  trailing?: React.ReactNode
}) {
  return (
    <div
      data-selected={selected ? '' : undefined}
      className="list-row flex min-h-11 min-w-0 items-center rounded-control"
    >
      <Button
        type="button"
        variant="plain"
        size="none"
        aria-pressed={selected}
        onClick={onClick}
        onContextMenu={onContextMenu}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-control px-3 text-left text-body text-brand-text"
      >
        <span className="flex min-w-0 flex-1">{label}</span>
        {count !== undefined ? (
          <span className="text-meta text-brand-label tabular-nums">
            {count}
          </span>
        ) : null}
      </Button>
      {trailing}
    </div>
  )
}

const editFormId = 'session-tag-edit'

/** a user tag: the row filters; the pencil (or a right-click / long-press
 * on the row) opens its 编辑标签 page */
function TagRow({
  tag,
  count,
  selected,
  onChoose,
  onEdit,
}: {
  tag: string
  count: number
  selected: boolean
  onChoose: () => void
  onEdit: () => void
}) {
  const { t } = useLingui()
  const colors = useTagColors()
  const inbox = useInboxTags().includes(tag)
  return (
    <div data-managed-tag={tag}>
      <PanelRow
        selected={selected}
        onClick={onChoose}
        onContextMenu={(event) => {
          event.preventDefault()
          onEdit()
        }}
        label={
          <span className="flex min-w-0 items-center gap-1.5">
            <UserTag tag={tag} color={colors[tag]} className="py-0.5" />
            {inbox ? (
              <Inbox
                size={14}
                role="img"
                aria-label={t`Shown in Inbox`}
                data-inbox-tag=""
                className="shrink-0 text-brand-label"
              />
            ) : null}
          </span>
        }
        count={count}
        trailing={
          <Button
            type="button"
            variant="plain"
            size="none"
            aria-label={t`Edit ${tag}`}
            title={t`Edit ${tag}`}
            onClick={onEdit}
            className="flex size-11 shrink-0 items-center justify-center rounded-control text-brand-muted hover:bg-current/10"
          >
            <Pencil size={16} aria-hidden />
          </Button>
        }
      />
    </div>
  )
}

/**
 * 编辑标签: name and colour are a draft, saved together by 完成 (the
 * header's action, a submit of this form) — every session with the tag
 * follows. Delete is the page's last row and asks in place first.
 */
function TagEditPage({
  tag,
  count,
  known,
  onDone,
}: {
  tag: string
  count: number
  known: ReadonlyArray<string>
  onDone: (name: string) => void
}) {
  const { t } = useLingui()
  const colors = useTagColors()
  const setColor = useSetTagColor()
  const manage = useManageTag()
  const [name, setName] = useState(tag)
  const [color, setDraftColor] = useState(colors[tag] ?? '')
  // a switch acts at once (docs/web-ux.md §6), not on 完成: as a draft, a
  // flip then back (the arrow, not 完成) dropped it and it read as "won't
  // switch on" (2026-12-04)
  const stored = useInboxTags().includes(tag)
  // the finger's last flip holds until the newest write settles: a list
  // poll landing between two quick writes cannot flip it back
  const [intent, setIntent] = useState<boolean | null>(null)
  const inbox = intent ?? stored
  const [confirming, setConfirming] = useState(false)
  const next = name.trim()
  const merges = next !== tag && known.includes(next)
  const save = async () => {
    if (!next) return
    onDone(next)
    // the colour first, on the old name: a rename carries it along
    if (color !== (colors[tag] ?? ''))
      await setColor.mutateAsync({ tag, color }).catch(() => undefined)
    if (next !== tag) manage.mutate({ tag, action: 'rename', to: next })
  }
  return (
    <form
      id={editFormId}
      data-testid="session-tag-edit"
      className="grid gap-4 px-4 pb-4"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <label className="grid gap-1.5">
        <span className="text-meta text-brand-label">{t`Name`}</span>
        <Input
          value={name}
          maxLength={24}
          enterKeyHint="done"
          aria-label={t`Name`}
          onChange={(event) => setName(event.target.value)}
        />
        {merges ? (
          <span className="text-meta text-brand-label">
            {t`Merges into the existing tag ${next}`}
          </span>
        ) : null}
      </label>
      <section className="grid gap-1.5">
        <h3 className="text-meta text-brand-label">{t`Colour`}</h3>
        <TagColorPicker tag={tag} color={color} onPick={setDraftColor} />
      </section>
      <SettingRow
        id="session-tag-inbox"
        className="rounded-card bg-brand-surface"
        label={t`Show in Inbox`}
        hint={t`Idle sessions with it wait at the end of the Inbox; not counted in its badge`}
        control={
          <Switch
            id="session-tag-inbox"
            checked={inbox}
            onCheckedChange={(on) => {
              setIntent(on)
              // per-call callbacks run for the newest mutate only
              manage.mutate(
                { tag, action: 'inbox', inbox: on },
                { onSettled: () => setIntent(null) },
              )
            }}
          />
        }
      />
      <p className="flex flex-wrap items-center gap-2 text-meta text-brand-label">
        <UserTag tag={next || tag} color={color} className="py-0.5" />
        {t`On ${count} session(s)`}
      </p>
      <div className="border-t border-brand-edge pt-3">
        {confirming ? (
          <div className="grid gap-2" role="alert">
            <p className="text-body text-brand-text">
              {t`Remove ${tag} from ${count} session(s)?`}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="plain"
                onClick={() => setConfirming(false)}
              >
                {t`Cancel`}
              </Button>
              <Button
                type="button"
                variant="solid"
                className="bg-brand-error text-white hover:bg-brand-error"
                onClick={() => {
                  manage.mutate({ tag, action: 'delete' })
                  onDone('')
                }}
              >
                {t`Delete`}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            variant="plain"
            onClick={() => setConfirming(true)}
            className="w-full justify-center text-brand-error"
          >
            {t`Delete tag`}
          </Button>
        )}
      </div>
    </form>
  )
}
