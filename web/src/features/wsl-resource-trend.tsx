import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { useLocale } from '#/lib/locale-context'
import type { ResourceHistorySample } from './host-resource-queries'

type Minutes = 15 | 60 | 120

function TrendLine({
  id,
  samples,
  start,
  end,
  max,
  value,
  color,
}: {
  id: string
  samples: ResourceHistorySample[]
  start: number
  end: number
  max: number
  value: (sample: ResourceHistorySample) => number
  color: string
}) {
  const point = (sample: ResourceHistorySample) => ({
    x: ((sample.sampled_at - start) / (end - start)) * 600,
    y: 43 - (Math.min(max, value(sample)) / max) * 39,
  })
  const path = samples
    .map((sample, index) => {
      const { x, y } = point(sample)
      const command =
        index === 0 ||
        sample.sampled_at - samples[index - 1].sampled_at > 90_000
          ? 'M'
          : 'L'
      const tick =
        command === 'M' ? ` L${(x + 3).toFixed(1)} ${y.toFixed(1)}` : ''
      return `${command}${x.toFixed(1)} ${y.toFixed(1)}${tick}`
    })
    .join(' ')
  const last = samples.at(-1)
  const endPoint = last ? point(last) : null
  return (
    <svg
      data-testid={`wsl-trend-${id}`}
      data-points={samples.length}
      className={`h-11 w-full ${color}`}
      viewBox="0 0 600 48"
      preserveAspectRatio="none"
      aria-hidden
    >
      <path d="M0 43H600" className="stroke-brand-edge" strokeWidth="1" />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      {endPoint ? (
        <circle cx={endPoint.x} cy={endPoint.y} r="3" fill="currentColor" />
      ) : null}
    </svg>
  )
}

export function WslResourceTrend({
  history,
  cpus,
}: {
  history: ResourceHistorySample[]
  cpus: number
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const [minutes, setMinutes] = useState<Minutes>(15)
  const [cursor, setCursor] = useState(-1)
  const now = Date.now()
  const start = now - minutes * 60_000
  const samples = history.filter(
    (sample) => sample.sampled_at >= start && sample.sampled_at <= now,
  )
  const selectedIndex =
    cursor < 0 ? samples.length - 1 : Math.min(cursor, samples.length - 1)
  const selected = samples.at(selectedIndex)
  const time = (ms: number) =>
    new Date(ms).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    })
  const cpuCount = Math.max(1, cpus)
  const loadPercent = (sample: ResourceHistorySample) =>
    (sample.loadavg_1 / cpuCount) * 100
  const rows = [
    {
      id: 'cpu',
      label: t`CPU used`,
      value: (sample: ResourceHistorySample) => sample.cpu_used_pct,
      max: 100,
      color: 'text-status-running',
      format: (sample: ResourceHistorySample) =>
        `${sample.cpu_used_pct.toFixed(1)}%`,
    },
    {
      id: 'load',
      label: t`Load / CPU`,
      value: loadPercent,
      max: Math.max(
        100,
        Math.ceil(Math.max(0, ...samples.map(loadPercent)) / 25) * 25,
      ),
      color: 'text-status-waiting',
      format: (sample: ResourceHistorySample) =>
        `${sample.loadavg_1.toFixed(1)} / ${cpuCount}`,
    },
    {
      id: 'io',
      label: t`I/O pressure`,
      value: (sample: ResourceHistorySample) => sample.psi_io_some10,
      max: 100,
      color: 'text-status-error',
      format: (sample: ResourceHistorySample) =>
        `${sample.psi_io_some10.toFixed(1)}%`,
    },
    {
      id: 'memory',
      label: t`Memory used`,
      value: (sample: ResourceHistorySample) => sample.mem_used_pct,
      max: 100,
      color: 'text-brand-muted',
      format: (sample: ResourceHistorySample) =>
        `${sample.mem_used_pct.toFixed(1)}%`,
    },
  ]
  return (
    <section
      data-testid="wsl-resource-trend"
      className="grid min-w-0 gap-3 border-t border-brand-edge px-3 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-caption font-medium">{t`WSL resource history`}</h3>
        <div
          className="inline-flex overflow-hidden rounded-sm border border-brand-edge"
          role="group"
          aria-label={t`Time range`}
        >
          {(
            [
              [15, t`15 minutes`],
              [60, t`1 hour`],
              [120, t`2 hours`],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              type="button"
              variant="plain"
              data-testid={`wsl-range-${value}`}
              aria-pressed={minutes === value}
              onClick={() => {
                setMinutes(value)
                setCursor(-1)
              }}
              className={`min-h-9 px-2 text-meta outline-none focus-visible:ring-2 focus-visible:ring-brand-running ${minutes === value ? 'bg-brand-edge text-brand-text' : 'bg-brand-surface text-brand-muted'}`}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      {selected ? (
        <>
          <div className="grid gap-2">
            {rows.map((row) => (
              <div
                key={row.id}
                className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)_5.5rem] items-center gap-2 text-meta sm:grid-cols-[7rem_minmax(0,1fr)_7rem]"
              >
                <span className="truncate text-brand-label">{row.label}</span>
                <TrendLine
                  id={row.id}
                  samples={samples}
                  start={start}
                  end={now}
                  max={row.max}
                  value={row.value}
                  color={row.color}
                />
                <span
                  className="text-right tabular-nums"
                  data-testid={`wsl-trend-value-${row.id}`}
                >
                  {row.format(selected)}
                </span>
              </div>
            ))}
          </div>
          <div className="grid gap-1">
            <Input
              type="range"
              variant="bare"
              data-testid="wsl-trend-cursor"
              min={0}
              max={Math.max(0, samples.length - 1)}
              value={Math.max(0, selectedIndex)}
              disabled={samples.length < 2}
              onChange={(event) => setCursor(Number(event.target.value))}
              aria-label={t`Select sample time`}
              aria-valuetext={time(selected.sampled_at)}
              className="w-full accent-brand-running"
            />
            <div className="flex justify-between text-meta tabular-nums text-brand-muted">
              <span>{time(start)}</span>
              <span data-testid="wsl-trend-time" className="text-brand-text">
                {time(selected.sampled_at)}
              </span>
              <span>{time(now)}</span>
            </div>
          </div>
        </>
      ) : (
        <p className="text-meta text-brand-muted">{t`No history samples`}</p>
      )}
    </section>
  )
}
