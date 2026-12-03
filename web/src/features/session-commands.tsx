// Agent command sheet and the shared history picker. Archived conversations
// resume in a sibling pane; the current conversation stays available.
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { MountOnOpen, Sheet } from '#/components/ui/sheet'
import { Segmented } from '#/components/deck/segmented'
import { useLocale } from '#/lib/locale-context'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { cn } from '#/lib/utils'
import type { Outgoing } from './session-composer'
import { detailKey, readDetail } from './session-detail-read'
import type { TitleHistoryItem } from './session-detail-types'
import { TitleHistoryTimeline } from './session-title-history'
import { ListSkeleton } from '#/components/deck/list-skeleton'

type HistoryItem = {
  id: string
  title?: string
  prompt?: string
  at: number
  open?: boolean
  can_switch: boolean
  unavailable?: string
  tasks?: Array<{ text: string; at?: number }>
  task_source?: 'titles' | 'prompts'
}

/** the bare `/resume` (no session named): the sheet, not the TUI picker */
export const isBareResume = (text: string) =>
  /^\/(resume|continue)$/i.test(text.trim())

/**
 * `/new` / `/clear` with text after it: Claude names the new session with that
 * text, and the name then rides every later /clear in the pane, so Claude never
 * generates a title again. The composer asks before sending one.
 */
export const namedClear = (text: string) =>
  /^\/(new|clear)\s+(\S[\s\S]*)$/i.exec(text.trim())?.[2]?.trim() ?? ''

/**
 * The 恢复会话 sheet, and `onSend` for the composer: a bare /resume opens the
 * sheet instead of the TUI picker; a Claude /new or /clear with text asks first.
 */
export function useResumeSheet(
  id: string,
  send: (message: Outgoing) => Promise<boolean>,
  agent?: string,
  currentTasks?: Array<TitleHistoryItem>,
) {
  const { t } = useLingui()
  const client = useQueryClient()
  const navigate = useNavigate()
  const { locale } = useLocale()
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState('')
  const [error, setError] = useState('')
  const onPick = async (item: HistoryItem) => {
    if (!item.can_switch || switching) return
    setSwitching(item.id)
    setError('')
    try {
      if (!item.open) {
        const reply = (await hostWrite('session.switch', {
          id,
          target: item.id,
        })) as { session_id?: string }
        if (reply.session_id !== item.id)
          throw new Error(t`The requested conversation did not start`)
      }
      if (!item.open) {
        const key = detailKey(item.id)
        client.removeQueries({ queryKey: key, exact: true })
        await Promise.race([
          client.prefetchQuery({
            queryKey: key,
            queryFn: () => readDetail(client, item.id),
          }),
          new Promise((resolve) => setTimeout(resolve, 1_000)),
        ])
      }
      void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
      await navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: locale === 'en' ? undefined : locale, id: item.id },
      })
      setOpen(false)
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setSwitching('')
    }
  }
  const onSend = (message: Outgoing) => {
    if (isBareResume(message.text)) {
      setOpen(true)
      return Promise.resolve(true)
    }
    const name = agent === 'claude' ? namedClear(message.text) : ''
    if (
      name &&
      !window.confirm(
        t`The text after the command becomes the new session's name ("${name}"), carried across every later /clear, and Claude stops generating titles. Send anyway?`,
      )
    )
      return Promise.resolve(false)
    return send(message)
  }
  return {
    onSend,
    open: () => setOpen(true),
    element: (
      <MountOnOpen open={open}>
        <ResumeSheet
          id={id}
          open={open}
          onOpenChange={setOpen}
          onPick={(item) => void onPick(item)}
          switching={switching}
          error={error}
          currentTasks={currentTasks ?? []}
        />
      </MountOnOpen>
    ),
  }
}

function useAgo() {
  const { t } = useLingui()
  return (ms: number) => {
    const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000))
    if (minutes < 1) return t`just now`
    if (minutes < 60) return t`${minutes} min ago`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return t`${hours} h ago`
    const days = Math.round(hours / 24)
    return t`${days} d ago`
  }
}

function ResumeSheet({
  id,
  open,
  onOpenChange,
  onPick,
  switching,
  error,
  currentTasks,
}: {
  id: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (item: HistoryItem) => void
  switching: string
  error: string
  currentTasks: Array<TitleHistoryItem>
}) {
  const { t } = useLingui()
  const ago = useAgo()
  const [expandedId, setExpandedId] = useState('')
  const [chosenTab, setChosenTab] = useState<'sessions' | 'tasks' | null>(null)
  const history = useQuery({
    queryKey: ['remote', 'session-history', id],
    enabled: open,
    staleTime: 10_000,
    queryFn: async () =>
      (
        (await hostRead('session.history', { id })) as {
          sessions: Array<HistoryItem>
        }
      ).sessions,
  })
  const items = history.data ?? []
  const tab =
    chosenTab ??
    (!history.isPending && items.length === 0 && currentTasks.length > 0
      ? 'tasks'
      : 'sessions')
  const titleCounts = new Map<string, number>()
  for (const item of items) {
    if (item.title)
      titleCounts.set(item.title, (titleCounts.get(item.title) ?? 0) + 1)
  }
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t`Switch conversation`}
      testId="resume-sheet"
      write
    >
      {currentTasks.length > 0 ? (
        <Segmented
          label={t`Conversation views`}
          value={tab}
          onChange={setChosenTab}
          options={[
            {
              value: 'sessions',
              label: t`Past conversations`,
              count: items.length,
            },
            {
              value: 'tasks',
              label: t`Task timeline`,
              count: currentTasks.length,
            },
          ]}
          className="mx-4 mb-2"
        />
      ) : null}
      {error ? (
        <p role="alert" className="px-4 pb-2 text-caption text-status-error">
          {error}
        </p>
      ) : null}
      {tab === 'tasks' ? (
        <div className="px-4 pb-4">
          <TitleHistoryTimeline
            history={currentTasks}
            defaultLimit={currentTasks.length}
            compact
            testId="switch-task-timeline"
          />
        </div>
      ) : history.isPending ? (
        <ListSkeleton rows={4} lines={2} rowClassName="px-4" />
      ) : history.isError ? (
        <p className="px-4 py-6 text-center text-body text-status-error">
          {history.error.message}
        </p>
      ) : items.length === 0 ? (
        <p className="px-4 py-6 text-center text-caption text-brand-muted">
          {t`No earlier conversations in this worktree`}
        </p>
      ) : (
        <ul className="divide-y divide-brand-edge px-4 pb-2">
          {items.map((item) => {
            const repeated = Boolean(
              item.title && (titleCounts.get(item.title) ?? 0) > 1,
            )
            const primary =
              repeated && item.prompt
                ? item.prompt
                : item.title || item.prompt || t`Untitled session`
            const secondary =
              repeated && item.prompt
                ? `${item.title} · ${item.id.slice(0, 8)}`
                : item.prompt || item.id.slice(0, 8)
            const expanded = expandedId === item.id
            return (
              <li
                key={item.id}
                className="grid grid-cols-[minmax(0,1fr)_2.75rem] items-stretch"
              >
                <Button
                  variant="plain"
                  type="button"
                  disabled={!item.can_switch || Boolean(switching)}
                  data-resume={item.id}
                  onClick={() => onPick(item)}
                  className="grid min-h-16 min-w-0 grid-cols-[minmax(0,1fr)_auto] content-center gap-x-3 gap-y-0.5 py-2 pr-2 text-left disabled:opacity-50"
                >
                  <span className="line-clamp-2 min-w-0 break-words text-body font-medium leading-snug">
                    {primary}
                  </span>
                  <span className="shrink-0 text-meta text-brand-label">
                    {switching === item.id
                      ? t`Resuming conversation…`
                      : item.open
                        ? t`open in a pane`
                        : ago(item.at)}
                  </span>
                  <span className="col-span-2 truncate text-caption text-brand-muted">
                    {secondary}
                  </span>
                  {!item.can_switch ? (
                    <span className="col-span-2 text-caption text-brand-muted">
                      {t`Agent unavailable`}
                    </span>
                  ) : null}
                </Button>
                {item.tasks && item.tasks.length > 1 ? (
                  <Button
                    variant="plain"
                    type="button"
                    aria-label={
                      item.task_source === 'titles'
                        ? t`Task timeline`
                        : t`Recent requests`
                    }
                    title={
                      item.task_source === 'titles'
                        ? t`Task timeline`
                        : t`Recent requests`
                    }
                    aria-expanded={expanded}
                    aria-controls={`history-tasks-${item.id}`}
                    onClick={() => setExpandedId(expanded ? '' : item.id)}
                    className="flex min-h-11 items-center justify-center text-brand-muted"
                  >
                    <ChevronDown
                      size={17}
                      aria-hidden
                      className={cn(
                        'transition-transform',
                        expanded && 'rotate-180',
                      )}
                    />
                  </Button>
                ) : (
                  <span aria-hidden />
                )}
                {expanded && item.tasks ? (
                  <div
                    id={`history-tasks-${item.id}`}
                    className="col-span-2 border-l border-brand-edge py-2 pl-3"
                  >
                    <p className="text-meta text-brand-label">
                      {item.task_source === 'titles'
                        ? t`Task timeline`
                        : t`Recent requests`}
                    </p>
                    <ol className="grid gap-2 pt-2">
                      {item.tasks.map((task, index) => (
                        <li
                          key={`${task.at ?? index}-${index}`}
                          className="grid gap-0.5 text-caption text-brand-muted"
                        >
                          <span className="break-words">{task.text}</span>
                          {task.at ? (
                            <span className="text-meta text-brand-label">
                              {ago(task.at)}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}

/**
 * The common Claude commands as taps. Each is sent as typed would be; the
 * ones that print (/context, /usage, /model) show their output in the
 * conversation as a command row (chat-command.tsx).
 */
export function CommandPanel({
  open,
  agent,
  disabled,
  onCommand,
  onDraft,
  onResume,
  onClose,
}: {
  open: boolean
  agent?: string
  disabled: boolean
  onCommand: (text: string) => void
  /** put text in the composer to add to before sending */
  onDraft: (text: string) => void
  onResume: () => void
  onClose: () => void
}) {
  const { t } = useLingui()
  const isAgy = agent === 'agy'
  const commands: Array<{ label: string; hint: string; run: () => void }> =
    isAgy
      ? [
          {
            label: '/compact',
            hint: t`summarise the context`,
            run: () => onCommand('/compact'),
          },
          {
            label: '/new',
            hint: t`start a fresh conversation`,
            run: () => onCommand('/new'),
          },
          {
            label: '/plan …',
            hint: t`outline a plan before editing`,
            run: () => onDraft('/plan '),
          },
          {
            label: '/config',
            hint: t`agent settings and execution mode`,
            run: () => onCommand('/config'),
          },
          {
            label: '/permissions',
            hint: t`manage tool permission rules`,
            run: () => onCommand('/permissions'),
          },
          {
            label: '/model',
            hint: t`switch the model`,
            run: () => onDraft('/model '),
          },
        ]
      : [
          {
            label: '/compact',
            hint: t`summarise the context`,
            run: () => onCommand('/compact'),
          },
          {
            label: '/compact …',
            hint: t`with what to keep`,
            run: () => onDraft('/compact '),
          },
          {
            label: '/new',
            hint: t`start a fresh conversation`,
            run: () => onCommand('/new'),
          },
          { label: '/resume', hint: t`pick an earlier one`, run: onResume },
          {
            label: '/context',
            hint: t`context usage`,
            run: () => onCommand('/context'),
          },
          {
            label: '/usage',
            hint: t`cost and limits`,
            run: () => onCommand('/usage'),
          },
        ]
  const models = isAgy ? [] : ['opus', 'sonnet', 'haiku', 'default']
  const key =
    'grid h-12 place-content-center gap-0.5 rounded-card px-1 disabled:opacity-40'
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={isAgy ? t`Antigravity commands` : t`Claude commands`}
      testId="session-commands-sheet"
      write
    >
      <div className="grid gap-3 px-4">
        <p className="text-meta text-brand-label">
          {disabled
            ? t`Turn on write access in Settings to send commands`
            : isAgy
              ? t`Antigravity commands, sent into the pane`
              : t`Claude commands, sent into the pane`}
        </p>
        <div
          role="group"
          aria-label={t`Commands`}
          data-testid="session-commands"
          className="grid grid-cols-3 gap-1.5"
        >
          {commands.map((command) => (
            <Button
              variant="key"
              key={command.label}
              type="button"
              disabled={disabled}
              title={command.label === '/new' ? 'Alt+N' : undefined}
              aria-keyshortcuts={command.label === '/new' ? 'Alt+N' : undefined}
              onClick={() => {
                command.run()
                onClose()
              }}
              className={key}
            >
              <span className="font-mono text-caption leading-none">
                {command.label}
              </span>
              <span className="text-meta leading-none text-brand-label">
                {command.hint}
              </span>
            </Button>
          ))}
        </div>
        {models.length ? (
          <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
            <span className="text-meta text-brand-label">/model</span>
            {models.map((model) => (
              <Button
                variant="key"
                key={model}
                type="button"
                disabled={disabled}
                onClick={() => {
                  onCommand(`/model ${model}`)
                  onClose()
                }}
                className={cn('h-8 rounded-full px-3 font-mono text-caption')}
              >
                {model}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </Sheet>
  )
}
