import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HardDrive, RotateCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Sheet } from '#/components/ui/sheet'
import { SectionHeading } from '#/components/ui/section-heading'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { useDeviceState } from './device-state'
import { useConsoleMode, useRemoteState } from './console-mode'

type Progress = {
  task_id: string
  phase: string
  updated_at?: string
  active_attention?: number
  snapshot_windows?: number
  reclaimed_bytes?: number
  vhdx_reduced_bytes?: number
  compact_elapsed_seconds?: number
  after_vhdx_bytes?: number
  after_free_bytes?: number
  failed_stage?: string
  error?: string
  history?: Array<{ phase: string; at: string }>
}
type LastRun = {
  origin: 'web' | 'cli'
  kind: 'compact' | 'resize'
  phase: string
  failed_stage?: string
  error?: string
  updated_at?: string
  resize_target_bytes?: number
  reclaimed_bytes?: number
}
type DiskSample = {
  heartbeat_at_ms?: number
  guest_size_bytes?: number
  gap_bytes?: number
}
type Reply = {
  phase?: string
  task?: Progress
  last?: LastRun
  disk?: DiskSample
}

// Below this, compacting frees too little to be worth stopping every session.
const smallGapBytes = 10 * 1024 ** 3
const gib = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GiB`

function lastRunTime(at?: string) {
  const time = at ? new Date(at) : null
  if (!time || Number.isNaN(time.getTime())) return ''
  return time.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function localDeviceId() {
  if (typeof window === 'undefined') return 'local'
  try {
    const key = 'wezdeck-disk-reclaim-device'
    let id = window.localStorage.getItem(key)
    if (!id) {
      id = crypto.randomUUID()
      window.localStorage.setItem(key, id)
    }
    return id
  } catch {
    return 'local'
  }
}

const activePhases = new Set([
  'queued',
  'preparing',
  'preflight',
  'trimming',
  'compacting',
  'backing_up',
  'verifying_backup',
  'resizing',
  'restarting',
  'checking_disk',
  'restoring',
  'verifying',
])

export function DiskReclaimControl() {
  const { t } = useLingui()
  const mode = useConsoleMode()
  const remote = useRemoteState()
  const device = useDeviceState()
  const client = useQueryClient()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [localId] = useState(localDeviceId)
  const targetDevice = mode === 'local' ? localId : (device.id ?? '')
  const reachable =
    mode === 'local' ||
    ((remote.mode === 'websocket' || remote.mode === 'webrtc') &&
      device.state === 'approved')
  const key = useMemo(
    () => ['disk.reclaim.status', targetDevice],
    [targetDevice],
  )
  const status = useQuery({
    queryKey: key,
    queryFn: async () =>
      (await hostRead('disk.reclaim.status', {
        target_device: targetDevice,
      })) as Reply,
    enabled: reachable && Boolean(targetDevice),
    refetchInterval: 3_000,
    retry: false,
  })
  useEffect(() => {
    const onProgress = (event: Event) => {
      const next = (event as CustomEvent<Progress>).detail
      if (!next.task_id) return
      client.setQueryData<Reply>(key, (current) => {
        if (!current?.task || current.task.task_id !== next.task_id)
          return current
        return { ...current, task: { ...current.task, ...next } }
      })
      void client.invalidateQueries({ queryKey: key })
    }
    window.addEventListener('wezdeck:disk-reclaim-progress', onProgress)
    return () =>
      window.removeEventListener('wezdeck:disk-reclaim-progress', onProgress)
  }, [client, key])
  const start = useMutation({
    mutationFn: async () =>
      (await hostWrite('disk.reclaim.start', {
        confirm: true,
        target_device: targetDevice,
      })) as {
        task_id: string
      },
    onSuccess: ({ task_id }) => {
      setConfirmOpen(false)
      client.setQueryData<Reply>(key, (current) => ({
        ...current,
        task: { task_id, phase: 'queued' },
      }))
      void client.invalidateQueries({ queryKey: key })
    },
    onError: (error) => toast.error(error.message),
  })
  const progress = status.data?.task
  const reclaimedGiB = ((progress?.reclaimed_bytes ?? 0) / 1024 ** 3).toFixed(1)
  const observedGiB = ((progress?.vhdx_reduced_bytes ?? 0) / 1024 ** 3).toFixed(
    1,
  )
  const compactSeconds = Math.floor(progress?.compact_elapsed_seconds ?? 0)
  const compactMinutes = Math.floor(compactSeconds / 60)
  const compactRemainder = compactSeconds % 60
  const phaseLabel: Record<string, string> = {
    queued: t`Queued`,
    preparing: t`Preparing`,
    preflight: t`Checking`,
    trimming: t`Reclaiming guest blocks`,
    compacting: t`Compacting VHDX`,
    backing_up: t`Backing up VHDX`,
    verifying_backup: t`Verifying backup`,
    resizing: t`Shrinking the virtual disk cap`,
    restarting: t`Restarting WSL`,
    checking_disk: t`Checking the disk`,
    restoring: t`Restoring the backup`,
    verifying: t`Checking services`,
    complete: t`Completed`,
    failed: t`Failed`,
    blocked: t`Blocked`,
  }
  if (mode !== 'local' && device.state !== 'approved') return null
  return (
    <section className="grid gap-2">
      <SectionHeading
        as="h2"
        className="bg-brand-deck"
      >{t`WSL disk`}</SectionHeading>
      <div className="flex flex-wrap items-center gap-3 px-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={
            !reachable ||
            start.isPending ||
            activePhases.has(progress?.phase ?? '')
          }
          onClick={() => setConfirmOpen(true)}
        >
          <HardDrive size={16} aria-hidden />
          {t`Compact and restart WSL`}
        </Button>
        {progress ? (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-meta text-brand-muted"
          >
            {activePhases.has(progress.phase) ? (
              <RotateCw size={14} className="animate-spin" aria-hidden />
            ) : null}
            {phaseLabel[progress.phase] ?? progress.phase}
          </span>
        ) : null}
      </div>
      {status.data?.disk && !activePhases.has(progress?.phase ?? '') ? (
        <GapLine disk={status.data.disk} />
      ) : null}
      {status.data?.last && !progress ? (
        <LastRunLine
          last={status.data.last}
          disk={status.data.disk}
          phaseLabel={phaseLabel}
        />
      ) : null}
      {progress?.phase === 'complete' ? (
        <p className="px-1 text-meta text-brand-muted">
          {t`D drive recovered ${reclaimedGiB} GiB`}
        </p>
      ) : null}
      {progress?.phase === 'compacting' ? (
        <p className="px-1 text-meta tabular-nums text-brand-muted">
          {t`Elapsed ${compactMinutes}m ${compactRemainder}s`}
          {' · '}
          {t`Observed VHDX reduction ${observedGiB} GiB`}
        </p>
      ) : null}
      {!reachable && progress && activePhases.has(progress.phase) ? (
        <p role="status" className="px-1 text-meta text-brand-muted">
          {t`WSL offline; progress resumes after reconnect`}
        </p>
      ) : null}
      {progress?.phase === 'failed' ? (
        <p
          role="alert"
          className="break-words px-1 text-meta text-status-error"
        >
          {progress.failed_stage ? `${progress.failed_stage}: ` : ''}
          {progress.error || t`Recovery failed`}
        </p>
      ) : null}
      {progress?.history?.length ? (
        <ol className="grid gap-0.5 px-1 text-meta text-brand-muted">
          {progress.history.slice(-5).map((step) => (
            <li key={`${step.phase}:${step.at}`}>
              {new Date(step.at).toLocaleTimeString()} ·{' '}
              {phaseLabel[step.phase] ?? step.phase}
            </li>
          ))}
        </ol>
      ) : null}
      <Sheet
        open={confirmOpen}
        write
        title={t`Compact and restart WSL`}
        onOpenChange={setConfirmOpen}
      >
        <div className="grid gap-4 px-4">
          <p className="text-body text-brand-muted">
            {t`This stops every WSL session, including active agents. Tmux windows will be recreated, but in-progress agent turns will be interrupted.`}
          </p>
          <div className="flex flex-col-reverse gap-2.5 md:flex-row md:justify-end">
            <Button
              type="button"
              variant="key"
              size="md"
              onClick={() => setConfirmOpen(false)}
            >{t`Cancel`}</Button>
            <Button
              type="button"
              variant="solid"
              size="md"
              className="inline-flex items-center justify-center gap-2"
              disabled={start.isPending}
              onClick={() => start.mutate()}
            >
              <HardDrive size={16} aria-hidden /> {t`Confirm and start`}
            </Button>
          </div>
        </div>
      </Sheet>
    </section>
  )
}

function GapLine({ disk }: { disk: DiskSample }) {
  const { t } = useLingui()
  const gap = disk.gap_bytes ?? 0
  const size = gib(gap)
  return (
    <p
      data-testid="disk-reclaim-gap"
      className="px-1 text-meta tabular-nums text-brand-muted"
    >
      {gap < smallGapBytes
        ? t`About ${size} reclaimable; too little to be worth a restart`
        : t`About ${size} reclaimable`}
    </p>
  )
}

// The latest run whoever started it: this device, another one, or the CLI.
function LastRunLine({
  last,
  disk,
  phaseLabel,
}: {
  last: LastRun
  disk?: DiskSample
  phaseLabel: Partial<Record<string, string>>
}) {
  const { t } = useLingui()
  const when = lastRunTime(last.updated_at)
  const target = gib(last.resize_target_bytes ?? 0)
  const recovered = gib(last.reclaimed_bytes ?? 0)
  const stage = phaseLabel[last.failed_stage ?? ''] ?? last.failed_stage ?? '?'
  const failed = last.phase === 'failed'
  // A failed check can be a false alarm; a later disk-guard sample that read
  // the guest disk says it is mounted again.
  const readSince =
    failed &&
    (disk?.guest_size_bytes ?? 0) > 0 &&
    (disk?.heartbeat_at_ms ?? 0) > Date.parse(last.updated_at ?? '')
  const kind = last.kind === 'resize' ? t`Shrink to ${target}` : t`Compact`
  const origin = last.origin === 'cli' ? t`from the CLI` : t`from the Web`
  let result = phaseLabel[last.phase] ?? last.phase
  if (last.phase === 'complete')
    result = last.reclaimed_bytes
      ? t`completed, D drive recovered ${recovered}`
      : t`completed`
  if (failed) result = t`failed at ${stage}`
  return (
    <div data-testid="disk-reclaim-last" className="grid gap-0.5 px-1">
      <p className="text-meta tabular-nums text-brand-muted">
        {t`Last: ${when} ${kind}`}
        {' · '}
        {origin}
        {' · '}
        <span className={failed && !readSince ? 'text-status-error' : ''}>
          {result}
          {readSince ? t` (the disk has read fine since)` : ''}
        </span>
      </p>
      {failed && last.error ? (
        <p className="break-words text-meta text-brand-muted">{last.error}</p>
      ) : null}
    </div>
  )
}
