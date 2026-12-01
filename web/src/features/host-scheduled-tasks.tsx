import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Play, RefreshCcw } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { z } from '#/lib/zod'

import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { SectionHeading } from '#/components/ui/section-heading'
import { useLocale } from '#/lib/locale-context'
import { hostRead, hostWrite } from '#/lib/runtime-client'

const timerSchema = z.object({
  name: z.string(),
  description: z.string(),
  service: z.string().optional(),
  scope: z.enum(['user', 'system']),
  enabled: z.boolean(),
  manageable: z.boolean(),
  active: z.boolean(),
  next: z.string().optional(),
  last: z.string().optional(),
  result: z.string().optional(),
})
const cronSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  expression: z.string(),
  enabled: z.boolean(),
})
const externalSchema = z.object({
  kind: z.string(),
  rule: z.string(),
  health: z.string(),
  last_status: z.string().optional(),
  last: z.string().optional(),
  next: z.string().optional(),
})
const tasksSchema = z.object({
  user_timers: z.array(timerSchema),
  system_timers: z.array(timerSchema),
  cron: z.array(cronSchema),
  cron_synced: z.boolean(),
  fe1: z.array(externalSchema),
  fe1_available: z.boolean(),
})
type Tasks = z.infer<typeof tasksSchema>
type Timer = z.infer<typeof timerSchema>
type Cron = z.infer<typeof cronSchema>

const key = ['scheduled-tasks'] as const

function TaskTime({ value }: { value?: string }) {
  const { locale } = useLocale()
  if (!value) return <span>—</span>
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return <span>—</span>
  return (
    <time dateTime={value}>
      {parsed.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Singapore',
      })}
    </time>
  )
}

function TimerRow({
  timer,
  busy,
  onControl,
}: {
  timer: Timer
  busy: boolean
  onControl: (id: string, op: string, enabled?: boolean) => void
}) {
  const { t } = useLingui()
  const writable = timer.scope === 'user' && timer.manageable
  return (
    <li className="grid min-w-0 gap-2 border-b border-brand-edge py-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2 text-body text-brand-text">
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${timer.active ? 'bg-brand-running' : 'bg-brand-muted'}`}
          />
          <span className="truncate font-medium" title={timer.name}>
            {timer.name}
          </span>
        </div>
        <p
          className="truncate pl-4 text-caption text-brand-muted"
          title={timer.description}
        >
          {timer.description || timer.service || '—'}
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pl-4 text-caption text-brand-muted">
          <span>
            {t({ message: 'Next' })} <TaskTime value={timer.next} />
          </span>
          <span>
            {t({ message: 'Last' })} <TaskTime value={timer.last} />
          </span>
          {timer.result ? <span>{timer.result}</span> : null}
        </div>
      </div>
      {writable ? (
        <div className="flex items-center gap-2 pl-4 sm:pl-0">
          <label className="inline-flex min-h-10 items-center gap-2 text-caption text-brand-text">
            <Checkbox
              aria-label={t({ message: 'Enable timer' }) + ': ' + timer.name}
              checked={timer.enabled}
              disabled={busy}
              onCheckedChange={(checked) =>
                onControl(timer.name, 'set_enabled', checked === true)
              }
            />
            {timer.enabled ? t({ message: 'On' }) : t({ message: 'Off' })}
          </label>
          <Button
            type="button"
            variant="plain"
            size="icon"
            aria-label={t({ message: 'Run now' }) + ': ' + timer.name}
            title={t({ message: 'Run now' })}
            disabled={busy || !timer.service}
            onClick={() => onControl(timer.name, 'run_now')}
          >
            <Play size={16} aria-hidden />
          </Button>
        </div>
      ) : null}
    </li>
  )
}

function CronRow({
  job,
  synced,
  busy,
  onToggle,
}: {
  job: Cron
  synced: boolean
  busy: boolean
  onToggle: (id: string, enabled: boolean) => void
}) {
  const { t } = useLingui()
  return (
    <li className="grid min-w-0 gap-2 border-b border-brand-edge py-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0">
        <p
          className="truncate text-body font-medium text-brand-text"
          title={job.name}
        >
          {job.name}
        </p>
        {job.description ? (
          <p
            className="truncate text-caption text-brand-muted"
            title={job.description}
          >
            {job.description}
          </p>
        ) : null}
        <code className="block break-all text-caption text-brand-muted">
          {job.expression}
        </code>
      </div>
      <label className="inline-flex min-h-10 items-center gap-2 text-caption text-brand-text">
        <Checkbox
          aria-label={t({ message: 'Enable cron task' }) + ': ' + job.name}
          checked={job.enabled}
          disabled={busy || !synced}
          onCheckedChange={(checked) => onToggle(job.id, checked === true)}
        />
        {job.enabled ? t({ message: 'On' }) : t({ message: 'Off' })}
      </label>
    </li>
  )
}

export function ScheduledTasksPanel() {
  const { t } = useLingui()
  const client = useQueryClient()
  const [busy, setBusy] = useState('')
  const query = useQuery({
    queryKey: key,
    queryFn: async () => tasksSchema.parse(await hostRead('schedule.list')),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: false,
  })
  const control = async (payload: Record<string, unknown>, id: string) => {
    setBusy(id)
    try {
      const next: Tasks = tasksSchema.parse(
        await hostWrite('schedule.control', payload),
      )
      client.setQueryData(key, next)
      toast(t({ message: 'Scheduled task updated' }))
    } catch (error) {
      toast(
        error instanceof Error
          ? error.message
          : t({ message: 'Task update failed' }),
      )
    } finally {
      setBusy('')
    }
  }
  if (query.isPending)
    return <p role="status">{t({ message: 'Loading WSL tasks…' })}</p>
  if (query.isError)
    return <p role="alert">{t({ message: 'WSL tasks are unavailable.' })}</p>
  const tasks = query.data
  return (
    <div className="grid gap-6" data-testid="wsl-scheduled-tasks">
      <section>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 bg-brand-deck">
          <span aria-hidden className="section-cover" style={{ top: -20 }} />
          <SectionHeading>{t({ message: 'Other user timers' })}</SectionHeading>
          <Button
            type="button"
            variant="plain"
            size="icon"
            aria-label={t({ message: 'Refresh tasks' })}
            title={t({ message: 'Refresh tasks' })}
            onClick={() => void query.refetch()}
          >
            <RefreshCcw size={16} aria-hidden />
          </Button>
        </div>
        <ul>
          {tasks.user_timers
            .filter((timer) => timer.name !== 'wezdeck-habit-snapshot.timer')
            .map((timer) => (
              <TimerRow
                key={timer.name}
                timer={timer}
                busy={Boolean(busy)}
                onControl={(id, op, enabled) =>
                  void control({ kind: 'timer', id, op, enabled }, id)
                }
              />
            ))}
        </ul>
      </section>
      <section>
        <SectionHeading>{t({ message: 'User cron tasks' })}</SectionHeading>
        {!tasks.cron_synced ? (
          <p role="alert" className="py-2 text-caption text-status-waiting">
            {t({
              message:
                'Installed crontab differs from the machine source file. Editing is paused.',
            })}
          </p>
        ) : null}
        <ul>
          {tasks.cron.map((job) => (
            <CronRow
              key={job.id}
              job={job}
              synced={tasks.cron_synced}
              busy={Boolean(busy)}
              onToggle={(id, enabled) =>
                void control(
                  { kind: 'cron', id, op: 'set_enabled', enabled },
                  id,
                )
              }
            />
          ))}
        </ul>
      </section>
      <section>
        <SectionHeading>
          {t({ message: 'Application schedules' })}
        </SectionHeading>
        {tasks.fe1_available ? (
          <ul>
            {tasks.fe1.map((item) => (
              <li
                key={item.kind}
                className="grid gap-1 border-b border-brand-edge py-3 last:border-0"
              >
                <div className="flex items-center justify-between gap-2 text-body text-brand-text">
                  <span className="font-medium">fe1 · {item.kind}</span>
                  <span className="shrink-0 text-caption text-brand-muted">
                    {item.health}
                  </span>
                </div>
                <p className="text-caption text-brand-muted">{item.rule}</p>
                <div className="flex flex-wrap gap-x-4 text-caption text-brand-muted">
                  <span>
                    {t({ message: 'Last' })} <TaskTime value={item.last} />
                  </span>
                  {item.next ? (
                    <span>
                      {t({ message: 'Next' })} <TaskTime value={item.next} />
                    </span>
                  ) : null}
                  {item.last_status ? <span>{item.last_status}</span> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-3 text-caption text-brand-muted">
            {t({ message: 'fe1 local schedule is unavailable.' })}
          </p>
        )}
      </section>
      <section>
        <SectionHeading>{t({ message: 'System timers' })}</SectionHeading>
        <ul>
          {tasks.system_timers.map((timer) => (
            <TimerRow
              key={timer.name}
              timer={timer}
              busy={false}
              onControl={() => undefined}
            />
          ))}
        </ul>
      </section>
    </div>
  )
}
