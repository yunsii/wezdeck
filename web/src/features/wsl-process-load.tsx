import { useLingui } from '@lingui/react/macro'
import { Cpu } from 'lucide-react'

type ProcessSample = {
  pid: number
  comm: string
  cpu_pct?: number
  memory_pct?: number
}

type Sample = {
  psi_cpu_some10?: number
  psi_memory_some10?: number
  sample_duration_ms?: number
  top_cpu?: ProcessSample[]
  top_memory?: ProcessSample[]
}

const processPercent = (key: string, process: ProcessSample) => {
  const value = key === 'cpu' ? process.cpu_pct : process.memory_pct
  return value == null ? '—' : `${value.toFixed(1)}%`
}

export function WslProcessLoad({ sample }: { sample: Sample }) {
  const { t } = useLingui()
  const lists = [
    { key: 'cpu', label: t`CPU`, items: sample.top_cpu ?? [] },
    { key: 'memory', label: t`Memory`, items: sample.top_memory ?? [] },
  ]
  return (
    <div
      data-testid="wsl-process-load"
      className="grid min-w-0 gap-2 border-t border-brand-edge px-3 py-3"
    >
      <div className="inline-flex items-center gap-1.5 text-caption font-medium">
        <Cpu size={15} aria-hidden />
        {t`WSL process load`}
      </div>
      {lists.map(({ key, label, items }) => (
        <div key={key} className="grid min-w-0 gap-1 text-meta">
          <span className="text-brand-muted">{label}</span>
          {items.map((process) => (
            <div
              key={`${key}-${process.pid}`}
              className="flex min-w-0 justify-between gap-3 tabular-nums"
            >
              <span className="min-w-0 truncate">
                {process.comm}{' '}
                <span className="text-brand-muted">({process.pid})</span>
              </span>
              <span className="shrink-0">{processPercent(key, process)}</span>
            </div>
          ))}
          {items.length === 0 ? (
            <span className="text-brand-muted">{t`No process sample`}</span>
          ) : null}
        </div>
      ))}
      <p className="text-meta text-brand-muted">
        {t`Sampled every 30 seconds`} · {t`Collector`}{' '}
        {sample.sample_duration_ms ?? '—'} ms · {t`CPU PSI`}{' '}
        {sample.psi_cpu_some10 == null
          ? '—'
          : `${sample.psi_cpu_some10.toFixed(1)}%`}{' '}
        · {t`Memory PSI`}{' '}
        {sample.psi_memory_some10 == null
          ? '—'
          : `${sample.psi_memory_some10.toFixed(1)}%`}
      </p>
    </div>
  )
}
