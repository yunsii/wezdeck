import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Activity, HardDrive, MemoryStick, Search } from 'lucide-react'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { SectionHeading } from '#/components/ui/section-heading'
import { hostRead } from '#/lib/runtime-client'
import { useDeviceState } from './device-state'
import { useConsoleMode, useRemoteState } from './console-mode'
import { WslProcessLoad } from './wsl-process-load'

type Volume = {
  mount: string
  level: string
  avail_bytes: number
  size_bytes: number
  warn_avail_gib: number
  crit_avail_gib: number
}
type Resources = {
  sampled_at: number
  system: Volume
  wsl: Volume
  headroom_pct: number
  warn_headroom_pct: number
  crit_headroom_pct: number
  vhdx_bytes: number
  guest_used_bytes: number
  gap_bytes: number
  memory: {
    sampled_at: number
    level: string
    used_pct: number
    total_mib: number
    swap_used_pct: number
    swap_total_mib: number
    warn_pct: number
    crit_pct: number
    swap_warn_pct: number
    swap_crit_pct: number
    pressure_axis: string
    loadavg_1: number
    loadavg_5: number
    load_level: string
    load_warn: number
    load_crit: number
    cpus: number
    cpu_used_pct?: number
    psi_cpu_some10?: number
    psi_io_some10?: number
    psi_memory_some10?: number
    sample_duration_ms?: number
    top_cpu?: Array<{ pid: number; cpu_pct: number; comm: string }>
    top_memory?: Array<{ pid: number; memory_pct: number; comm: string }>
  }
}
type Candidate = {
  label: string
  path: string
  bytes: number
  kind: string
  count?: number
  volume: 'system' | 'wsl'
}
type CandidateReply = { items: Array<Candidate>; partial: boolean }

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`
const driveLabel = (mount: string) =>
  /^\/mnt\/[a-z]$/.test(mount) ? `${mount.at(-1)?.toUpperCase()}:` : mount
const pressure = (volume: Volume) =>
  volume.level === 'warn' ||
  volume.level === 'crit' ||
  (volume.size_bytes > 0 && volume.avail_bytes / volume.size_bytes <= 0.2)

function ThresholdMeter({
  id,
  label,
  value,
  warn,
  crit,
  max,
  warnLabel,
  critLabel,
  warnExclusive = false,
  critExclusive = false,
  format,
}: {
  id: string
  label: string
  value: number
  warn: number
  crit: number
  max: number
  warnLabel?: string
  critLabel?: string
  warnExclusive?: boolean
  critExclusive?: boolean
  format: (value: number) => string
}) {
  const { t } = useLingui()
  if (!(max > 0 && warn > 0 && crit > warn && max >= crit)) return null
  const warning = t({ message: 'Warning', context: 'resource-threshold' })
  const position = (number: number) =>
    Math.min(100, Math.max(0, (number / max) * 100))
  const first = position(warn)
  const second = position(crit)
  const bands = ['bg-brand-edge', 'bg-brand-waiting/25', 'bg-brand-error/25']
  const widths = [first, second - first, 100 - second]
  const critical = critExclusive ? value > crit : value >= crit
  const warningReached = warnExclusive ? value > warn : value >= warn
  const currentTone = critical
    ? 'bg-brand-error'
    : warningReached
      ? 'bg-brand-waiting'
      : 'bg-brand-running'
  const warningValue = warnLabel ?? `≥${format(warn)}`
  const criticalValue = critLabel ?? `≥${format(crit)}`
  return (
    <div
      data-testid={`resource-meter-${id}`}
      role="img"
      aria-label={`${label}: ${format(value)}; ${warning} ${warningValue}; ${t`Critical`} ${criticalValue}`}
      className="grid min-w-0 gap-1.5"
    >
      <span className="text-meta font-medium text-brand-label">{label}</span>
      <div className="relative flex h-2.5 w-full overflow-hidden rounded-sm bg-brand-edge">
        {widths.map((width, index) => (
          <span
            key={bands[index]}
            className={bands[index]}
            style={{ width: `${Math.max(0, width)}%` }}
          />
        ))}
        <span
          data-testid="resource-current-fill"
          className={`absolute inset-y-0 left-0 ${currentTone}`}
          style={{ width: `${position(value)}%` }}
        />
        <span
          className="absolute top-0 h-full w-0.5 bg-brand-waiting"
          style={{ left: `${first}%` }}
        />
        <span
          className="absolute top-0 h-full w-0.5 bg-brand-error"
          style={{ left: `${second}%` }}
        />
        <span
          data-testid="resource-current-marker"
          className="absolute top-0 h-full w-0.5 bg-brand-text ring-1 ring-brand-deck"
          style={{ left: `${Math.min(99, Math.max(0, position(value)))}%` }}
        />
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-meta tabular-nums text-brand-muted">
        <span className="font-medium text-brand-text">
          {t`Now`} {format(value)}
        </span>
        <span>
          <span
            aria-hidden
            className="mr-1 inline-block size-1.5 rounded-full bg-brand-waiting"
          />
          {warning} {warningValue}
        </span>
        <span>
          <span
            aria-hidden
            className="mr-1 inline-block size-1.5 rounded-full bg-brand-error"
          />
          {t`Critical`} {criticalValue}
        </span>
        <span>
          {t`Range`} 0–{format(max)}
        </span>
      </div>
    </div>
  )
}

function DiskVolumeTile({
  id,
  label,
  value,
  resources,
  fresh,
}: {
  id: 'system-disk' | 'wsl-disk'
  label: string
  value?: Volume
  resources?: Partial<Resources>
  fresh: boolean
}) {
  const { t } = useLingui()
  return (
    <div className="grid min-w-0 content-start gap-2 bg-brand-surface px-3 py-3">
      <div className="flex items-center justify-between gap-2 text-caption">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
          <HardDrive size={15} aria-hidden />
          {label}
        </span>
        <span className="shrink-0 text-brand-muted">
          {value?.mount ? driveLabel(value.mount) : '—'}
        </span>
      </div>
      <div className="text-body tabular-nums">
        {fresh && value?.size_bytes ? (
          <>
            {gib(value.avail_bytes)}{' '}
            <span className="text-brand-muted">/ {gib(value.size_bytes)}</span>
          </>
        ) : (
          '—'
        )}
      </div>
      {fresh && value?.size_bytes ? (
        <ThresholdMeter
          id={id}
          label={t`Host volume used`}
          value={100 * (1 - value.avail_bytes / value.size_bytes)}
          warn={
            100 * (1 - (value.warn_avail_gib * 1024 ** 3) / value.size_bytes)
          }
          crit={
            100 * (1 - (value.crit_avail_gib * 1024 ** 3) / value.size_bytes)
          }
          max={100}
          warnLabel={`${t`Available`} <${value.warn_avail_gib.toFixed(1)} GiB`}
          critLabel={`${t`Available`} ≤${value.crit_avail_gib.toFixed(1)} GiB`}
          warnExclusive
          format={(number) => `${number.toFixed(1)}%`}
        />
      ) : null}
      {fresh && id === 'wsl-disk' ? (
        <ThresholdMeter
          id="wsl-headroom"
          label={t`WSL write budget used`}
          value={100 - (resources?.headroom_pct ?? 0)}
          warn={100 - (resources?.warn_headroom_pct ?? 0)}
          crit={100 - (resources?.crit_headroom_pct ?? 0)}
          max={100}
          warnLabel={`${t`Available`} <${(resources?.warn_headroom_pct ?? 0).toFixed(1)}%`}
          critLabel={`${t`Available`} <${(resources?.crit_headroom_pct ?? 0).toFixed(1)}%`}
          warnExclusive
          critExclusive
          format={(number) => `${number.toFixed(1)}%`}
        />
      ) : null}
    </div>
  )
}

function useHostResourceQueries(showCandidates: boolean) {
  const mode = useConsoleMode()
  const remote = useRemoteState()
  const device = useDeviceState()
  const reachable =
    mode === 'local' ||
    ((remote.mode === 'websocket' || remote.mode === 'webrtc') &&
      device.state === 'approved')
  const resources = useQuery({
    queryKey: ['host.resources'],
    queryFn: async () =>
      (await hostRead('host.resources')) as Partial<Resources>,
    enabled: reachable,
    refetchInterval: 15_000,
    retry: false,
  })
  const candidates = useQuery({
    queryKey: ['host.disk.candidates'],
    queryFn: async () =>
      (await hostRead('host.disk.candidates')) as CandidateReply,
    enabled: reachable && showCandidates,
    staleTime: 60_000,
    retry: false,
  })
  return { resources, candidates }
}

export function HostResources() {
  const { t } = useLingui()
  const [showCandidates, setShowCandidates] = useState(false)
  const { resources, candidates } = useHostResourceQueries(showCandidates)
  const data = resources.data
  const now = Date.now()
  const diskFresh = Boolean(
    data?.sampled_at && now - data.sampled_at < 13 * 60_000,
  )
  const memoryFresh = Boolean(
    data?.memory?.sampled_at && now - data.memory.sampled_at < 90_000,
  )
  const volumes: Array<{
    id: 'system-disk' | 'wsl-disk'
    label: string
    value?: Volume
  }> = [
    { id: 'system-disk', label: t`System disk`, value: data?.system },
    { id: 'wsl-disk', label: t`WSL disk`, value: data?.wsl },
  ]
  const needsCleanup = volumes.some(({ value }) => value && pressure(value))
  const relevantCandidates = candidates.data?.items.filter((item) =>
    item.volume === 'system'
      ? Boolean(data?.system && pressure(data.system))
      : Boolean(data?.wsl && pressure(data.wsl)),
  )
  const candidateLabel = (item: Candidate) => {
    if (item.kind === 'dependencies') {
      const count = item.count ?? 0
      return t`Web dependencies in ${count} worktrees`
    }
    return (
      {
        'Go build cache': t`Go build cache`,
        'npm cache': t`npm cache`,
        'pnpm metadata cache': t`pnpm metadata cache`,
        'Chrome Service Worker cache': t`Chrome Service Worker cache`,
      }[item.label] ?? item.label
    )
  }
  const vhdxSize = gib(data?.vhdx_bytes ?? 0)
  const reusable = gib(data?.gap_bytes ?? 0)
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <SectionHeading
        as="h2"
        className="bg-brand-deck"
      >{t`Resources`}</SectionHeading>
      <div className="grid gap-px overflow-hidden rounded-md bg-brand-edge sm:grid-cols-2">
        {volumes.map(({ id, label, value }) => (
          <DiskVolumeTile
            key={id}
            id={id}
            label={label}
            value={value}
            resources={data}
            fresh={diskFresh}
          />
        ))}
        <div className="grid min-w-0 content-start gap-2 bg-brand-surface px-3 py-3">
          <div className="inline-flex items-center gap-1.5 text-caption font-medium">
            <Activity size={15} aria-hidden />
            {t`WSL CPU load`}
          </div>
          <div
            className={`text-body tabular-nums ${data?.memory?.load_level === 'crit' ? 'text-brand-error' : data?.memory?.load_level === 'warn' ? 'text-brand-waiting' : ''}`}
          >
            {memoryFresh
              ? `${data?.memory?.loadavg_1.toFixed(1)} / ${data?.memory?.cpus}`
              : '—'}
          </div>
          <span className="text-meta text-brand-muted">{t`1-minute load / logical CPUs`}</span>
          {memoryFresh && data?.memory ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-meta text-brand-muted">
              <span>
                {t`CPU used`}{' '}
                <strong data-testid="wsl-cpu-used" className="text-brand-text">
                  {data.memory.cpu_used_pct == null
                    ? '—'
                    : `${data.memory.cpu_used_pct.toFixed(1)}%`}
                </strong>
              </span>
              <span>
                {t`I/O pressure`}{' '}
                <strong
                  data-testid="wsl-io-pressure"
                  className="text-brand-text"
                >
                  {data.memory.psi_io_some10 == null
                    ? '—'
                    : `${data.memory.psi_io_some10.toFixed(1)}%`}
                </strong>
              </span>
            </div>
          ) : null}
          {memoryFresh ? (
            <ThresholdMeter
              id="cpu"
              label={t`1-minute load`}
              value={data?.memory?.loadavg_1 ?? 0}
              warn={data?.memory?.load_warn ?? 0}
              crit={data?.memory?.load_crit ?? 0}
              max={Math.max(
                data?.memory?.cpus ?? 0,
                (data?.memory?.load_crit ?? 0) * 1.2,
                (data?.memory?.loadavg_1 ?? 0) * 1.1,
              )}
              format={(number) => number.toFixed(1)}
            />
          ) : null}
        </div>
        <div className="grid min-w-0 content-start gap-2 bg-brand-surface px-3 py-3">
          <div className="inline-flex items-center gap-1.5 text-caption font-medium">
            <MemoryStick size={15} aria-hidden />
            {t`WSL memory`}
          </div>
          <div className="text-body tabular-nums">
            {memoryFresh && data?.memory
              ? `${data.memory.used_pct.toFixed(0)}% · swap ${data.memory.swap_used_pct.toFixed(0)}% · ${(data.memory.total_mib / 1024).toFixed(1)} GiB`
              : '—'}
          </div>
          {memoryFresh ? (
            <>
              <ThresholdMeter
                id="memory"
                label={t`Memory used`}
                value={data?.memory?.used_pct ?? 0}
                warn={data?.memory?.warn_pct ?? 0}
                crit={data?.memory?.crit_pct ?? 0}
                max={100}
                format={(number) => `${number.toFixed(0)}%`}
              />
              {(data?.memory?.swap_total_mib ?? 0) > 0 ? (
                <ThresholdMeter
                  id="swap"
                  label={t`Swap used`}
                  value={data?.memory?.swap_used_pct ?? 0}
                  warn={data?.memory?.swap_warn_pct ?? 0}
                  crit={data?.memory?.swap_crit_pct ?? 0}
                  max={100}
                  format={(number) => `${number.toFixed(0)}%`}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      {memoryFresh && data?.memory ? (
        <WslProcessLoad sample={data.memory} />
      ) : null}
      {diskFresh && data ? (
        <p className="px-1 text-meta text-brand-muted tabular-nums">
          {t`VHDX ${vhdxSize} · reusable inside ${reusable}`}
        </p>
      ) : null}
      {diskFresh && needsCleanup ? (
        <div className="grid gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => {
              if (showCandidates) void candidates.refetch()
              else setShowCandidates(true)
            }}
          >
            <Search size={15} aria-hidden />
            {t`Inspect reclaimable files`}
          </Button>
          {showCandidates ? (
            <div className="min-w-0 divide-y divide-brand-edge bg-brand-surface">
              {relevantCandidates?.map((item) => (
                <div
                  key={item.path}
                  className="flex min-w-0 items-start justify-between gap-3 px-3 py-2 text-caption"
                >
                  <span className="min-w-0">
                    <span className="block">{candidateLabel(item)}</span>
                    <span
                      className="block truncate text-meta text-brand-muted"
                      title={item.path}
                    >
                      {item.path}
                    </span>
                    {item.kind === 'dependencies' ? (
                      <span className="block text-meta text-brand-muted">{t`Shared hardlinks; reclaim may be smaller`}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {item.bytes > 0 ? gib(item.bytes) : '—'}
                  </span>
                </div>
              ))}
              {candidates.isPending ? (
                <p className="px-3 py-2 text-caption text-brand-muted">{t`Scanning…`}</p>
              ) : null}
              {candidates.isError ? (
                <p
                  role="alert"
                  className="px-3 py-2 text-caption text-brand-error"
                >{t`Scan unavailable`}</p>
              ) : null}
              {candidates.data && !relevantCandidates?.length ? (
                <p className="px-3 py-2 text-caption text-brand-muted">{t`No large rebuildable cache found`}</p>
              ) : null}
              {candidates.data?.partial ? (
                <p className="px-3 py-2 text-meta text-brand-muted">{t`Partial scan`}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
