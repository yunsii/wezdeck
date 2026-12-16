// The split an agent proposes (docs/session-groups.md), on the page of the
// session that proposes it: tick tasks, change one in place, start. Nothing
// is created before that, and the same proposal can be confirmed in chat
// instead. Keyboard: `p` (or Shift+Tab from the composer) reaches it, ↑ ↓
// walk the tasks, Space ticks, e opens one, Ctrl+Enter starts, Esc folds the
// open task and then lets go.
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'

import { Button } from '#/components/ui/button'
import { Select } from '#/components/ui/select'
import { Textarea } from '#/components/ui/textarea'
import { cn } from '#/lib/utils'
import { agentLabel } from './agent-avatar'
import { agentProfileLabel, useAgentProfiles } from './agent-profiles'
import { useSessions } from './console-sessions'
import { liveWarnings, toggleTask, writeSpawn } from './session-spawn'
import type { SpawnProposal, SpawnTask, SpawnWarning } from './session-spawn'

type Edit = Partial<Pick<SpawnTask, 'goal' | 'base' | 'agent'>>
type Draft = { picked: Array<string>; edits: Record<string, Edit> }

// what you changed survives a look at another session (this page's life)
const drafts = new Map<string, Draft>()

function useDraft(proposal: SpawnProposal) {
  const [draft, setDraft] = useState<Draft>(
    () =>
      drafts.get(proposal.code) ?? {
        picked: proposal.tasks.map((task) => task.key),
        edits: {},
      },
  )
  const save = (next: Draft) => {
    drafts.set(proposal.code, next)
    setDraft(next)
  }
  return {
    picked: draft.picked,
    tasks: proposal.tasks.map((task) => ({
      ...task,
      ...draft.edits[task.key],
    })),
    toggle: (key: string) =>
      save({
        ...draft,
        picked: toggleTask(proposal.tasks, draft.picked, key),
      }),
    edit: (key: string, change: Edit) =>
      save({
        ...draft,
        edits: {
          ...draft.edits,
          [key]: { ...draft.edits[key], ...change },
        },
      }),
  }
}

/** `p` (not while typing) moves to the card's first task */
function useProposalKey(focus: () => void) {
  const ref = useRef(focus)
  ref.current = focus
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key !== 'p' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.defaultPrevented ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[role=dialog], [role=alertdialog]')
      )
        return
      event.preventDefault()
      ref.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function SessionSpawnProposal({
  id,
  canWrite,
}: {
  id: string
  canWrite: boolean
}) {
  const proposal = useSessions().data?.spawn_proposals?.find(
    (item) => item.session_id === id,
  )
  return proposal ? (
    <ProposalCard
      key={proposal.code}
      proposal={proposal}
      disabled={!canWrite}
    />
  ) : null
}

function ProposalCard({
  proposal,
  disabled,
}: {
  proposal: SpawnProposal
  disabled: boolean
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const { picked, tasks, toggle, edit } = useDraft(proposal)
  const [open, setOpen] = useState('')
  const [cursor, setCursor] = useState(0)
  const [busy, setBusy] = useState<'' | 'start' | 'dismiss'>('')
  const [error, setError] = useState('')
  const rows = useRef<Array<HTMLButtonElement | null>>([])
  const focusRow = (index: number) => {
    setCursor(index)
    rows.current[index]?.focus()
  }
  useProposalKey(() => focusRow(cursor))
  const locked = disabled || busy !== ''
  const n = picked.length
  const total = tasks.length
  const ready =
    n > 0 &&
    tasks.every((task) => !picked.includes(task.key) || task.goal.trim())

  const write = async (op: 'start' | 'dismiss') => {
    if (locked || (op === 'start' && !ready)) return
    setBusy(op)
    setError('')
    try {
      await writeSpawn(
        client,
        op === 'dismiss'
          ? { op, code: proposal.code }
          : {
              op,
              code: proposal.code,
              tasks: tasks
                .filter((task) => picked.includes(task.key))
                .map(({ key, title, goal, base, agent }) => ({
                  key,
                  title,
                  goal: goal.trim(),
                  base,
                  agent,
                })),
            },
      )
      drafts.delete(proposal.code)
    } catch (e) {
      setError((e as Error).message)
      setBusy('')
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement
    // a select's popup is a portal: its keys bubble here through React
    if (!event.currentTarget.contains(target) || event.nativeEvent.isComposing)
      return
    const row = rows.current.findIndex((item) => item === target)
    const take = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      take()
      void write('start')
    } else if (event.key === 'Escape') {
      take()
      if (open) {
        const index = tasks.findIndex((task) => task.key === open)
        setOpen('')
        focusRow(index)
      } else target.blur()
    } else if (event.ctrlKey || event.metaKey || event.altKey || row < 0) {
      return
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      take()
      const step = event.key === 'ArrowDown' ? 1 : -1
      focusRow(Math.min(total - 1, Math.max(0, row + step)))
    } else if (event.key === 'e') {
      take()
      setOpen(open === tasks[row].key ? '' : tasks[row].key)
    }
  }

  return (
    <section
      data-testid="spawn-proposal"
      data-write
      aria-label={t`Split proposal`}
      aria-busy={busy !== ''}
      onKeyDown={onKeyDown}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-panel bg-brand-surface p-3"
    >
      <header className="grid gap-0.5">
        <h2 className="text-body font-semibold [overflow-wrap:anywhere]">
          {t`Split into ${total} session(s)`} · {proposal.group}
        </h2>
        <p className="text-meta text-brand-label">
          {t`Nothing is created until you start it.`}
        </p>
      </header>
      <ul className="grid min-w-0">
        {tasks.map((task, index) => (
          <TaskRow
            key={task.key}
            ref={(node) => {
              rows.current[index] = node
            }}
            task={task}
            number={index + 1}
            names={namesOf(task.depends_on, tasks)}
            checked={picked.includes(task.key)}
            open={open === task.key}
            tabbable={index === cursor}
            disabled={locked}
            onFocus={() => setCursor(index)}
            onToggle={() => toggle(task.key)}
            onOpen={() => setOpen(open === task.key ? '' : task.key)}
            onEdit={(change) => edit(task.key, change)}
          />
        ))}
      </ul>
      <Warnings
        warnings={liveWarnings(proposal.warnings, picked)}
        tasks={tasks}
      />
      {error ? (
        <p role="alert" className="text-caption break-words text-status-error">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="solid"
          size="md"
          type="button"
          data-testid="spawn-start"
          disabled={locked || !ready}
          onClick={() => void write('start')}
        >
          {busy === 'start' ? t`Starting…` : t`Start ${n} session(s)`}
        </Button>
        <Button
          variant="ghost"
          size="md"
          type="button"
          disabled={locked}
          onClick={() => void write('dismiss')}
        >
          {t`Don't split`}
        </Button>
        <span className="hidden text-meta text-brand-label md:inline">
          {t`p to get here · ↑↓ move · Space tick · e edit · Ctrl+Enter start`}
        </span>
      </div>
    </section>
  )
}

const namesOf = (keys: Array<string> | undefined, tasks: Array<SpawnTask>) =>
  (keys ?? [])
    .map((key) => tasks.find((task) => task.key === key)?.title ?? key)
    .join(', ')

function TaskRow({
  ref,
  task,
  number,
  names,
  checked,
  open,
  tabbable,
  disabled,
  onFocus,
  onToggle,
  onOpen,
  onEdit,
}: {
  ref: (node: HTMLButtonElement | null) => void
  task: SpawnTask
  number: number
  /** the tasks it waits for, by title */
  names: string
  checked: boolean
  open: boolean
  tabbable: boolean
  disabled: boolean
  onFocus: () => void
  onToggle: () => void
  onOpen: () => void
  onEdit: (change: Edit) => void
}) {
  const { t } = useLingui()
  const base =
    task.base === 'current' ? t`this session's commit` : t`latest mainline`
  const title = task.title
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li data-task={task.key} className="min-w-0">
      <div className="flex min-w-0 items-stretch">
        <Button
          ref={ref}
          variant="plain"
          type="button"
          role="checkbox"
          aria-checked={checked}
          tabIndex={tabbable ? 0 : -1}
          disabled={disabled}
          onFocus={onFocus}
          onClick={onToggle}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-control px-1 py-1 text-left hover:bg-brand-soft"
        >
          <span
            aria-hidden
            className={cn(
              'inline-flex size-5 shrink-0 items-center justify-center rounded-control border border-(--control-edge)',
              checked && 'border-brand-text bg-brand-text text-brand-deck',
            )}
          >
            {checked ? <Check size={14} strokeWidth={3} /> : null}
          </span>
          <span className="grid min-w-0 flex-1">
            <span
              className={cn(
                'truncate text-body font-medium',
                !checked && 'text-brand-muted',
              )}
            >
              {number}. {title}
            </span>
            <span className="truncate text-meta text-brand-label">
              {task.repo_label} · {base}
              {names ? ` · ${t`after ${names}`}` : ''}
            </span>
          </span>
        </Button>
        <Button
          variant="ghost"
          size="none"
          type="button"
          disabled={disabled}
          aria-expanded={open}
          aria-label={t`Edit ${title}`}
          onClick={onOpen}
          className="inline-flex min-w-11 items-center justify-center"
        >
          <Chevron size={16} aria-hidden />
        </Button>
      </div>
      {open ? (
        <TaskEditor task={task} disabled={disabled} onEdit={onEdit} />
      ) : null}
    </li>
  )
}

function TaskEditor({
  task,
  disabled,
  onEdit,
}: {
  task: SpawnTask
  disabled: boolean
  onEdit: (change: Edit) => void
}) {
  const { t } = useLingui()
  const profiles = useAgentProfiles().data?.profiles ?? []
  const agents = profiles.filter(
    (profile) => !profile.disabled || profile.id === task.agent,
  )
  const options = agents.some((profile) => profile.id === task.agent)
    ? agents.map((profile) => ({
        value: profile.id,
        label: agentProfileLabel(agents, profile.id),
      }))
    : [{ value: task.agent, label: agentLabel('', task.agent) }]
  const goalId = `spawn-goal-${task.key}`
  return (
    <div className="grid min-w-0 gap-2 py-2 pr-1 pl-8">
      <label htmlFor={goalId} className="text-meta text-brand-label">
        {t`Goal`}
      </label>
      <Textarea
        id={goalId}
        autoFocus
        rows={3}
        maxLength={4000}
        value={task.goal}
        disabled={disabled}
        onChange={(event) => onEdit({ goal: event.target.value })}
        className="field-sizing-content max-h-60 bg-brand-deck"
      />
      <div className="grid gap-2 md:grid-cols-2">
        {task.can_current ? (
          <div className="grid gap-1">
            <span className="text-meta text-brand-label">{t`Starts from`}</span>
            <Select
              size="lg"
              className="bg-brand-deck"
              aria-label={t`Starts from`}
              value={task.base}
              disabled={disabled}
              onValueChange={(base) =>
                onEdit({ base: base === 'current' ? 'current' : 'origin' })
              }
              options={[
                { value: 'origin', label: t`latest mainline` },
                { value: 'current', label: t`this session's commit` },
              ]}
            />
          </div>
        ) : null}
        <div className="grid gap-1">
          <span className="text-meta text-brand-label">{t`Agent`}</span>
          <Select
            size="lg"
            className="bg-brand-deck"
            aria-label={t`Agent`}
            value={task.agent}
            disabled={disabled}
            onValueChange={(agent) => onEdit({ agent })}
            options={options}
          />
        </div>
      </div>
      <div className="text-meta text-brand-muted">
        {t`Finished when`}
        <ul className="list-disc pl-4">
          {task.done.map((line) => (
            <li key={line} className="[overflow-wrap:anywhere]">
              {line}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function Warnings({
  warnings,
  tasks,
}: {
  warnings: Array<SpawnWarning>
  tasks: Array<SpawnTask>
}) {
  const { t } = useLingui()
  if (!warnings.length) return null
  const text = (warning: SpawnWarning) => {
    const who = warning.keys
      .map((key) => tasks.findIndex((task) => task.key === key) + 1)
      .join(' + ')
    const what = warning.what ?? ''
    return warning.kind === 'files'
      ? t`${who} both touch ${what}: they may conflict when merged`
      : warning.kind === 'env'
        ? t`${who} both use the ${what} environment: take turns`
        : t`This session has uncommitted changes; ${who} starts without them`
  }
  return (
    <ul className="grid gap-1 text-meta text-status-waiting">
      {warnings.map((warning) => {
        const line = text(warning)
        return (
          <li key={line} className="[overflow-wrap:anywhere]">
            {line}
          </li>
        )
      })}
    </ul>
  )
}
