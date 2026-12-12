import { useLingui } from '@lingui/react/macro'
import { Boxes } from 'lucide-react'

import type {
  AutoDormantStatus,
  InotifyUsage,
  WezdeckProcesses as Sample,
} from '#/lib/resource-alerts'
import { AutoDormantTile, InotifyUsageTile } from './inotify-usage'

const tone = (level: string) =>
  level === 'crit'
    ? 'text-status-error'
    : level === 'warn'
      ? 'text-status-waiting'
      : ''

/** a process role's name for people (relay → 中转) */
export function useWezdeckRole() {
  const { t } = useLingui()
  return (name: string) =>
    ({ relay: t`Relay`, local: t`Local entry`, otel: t`Telemetry` })[name] ??
    name
}

/**
 * WezDeck's own long-running processes (host.resources `processes`): open
 * files and memory per role. A connection leak once grew the local entry to
 * ~9000 open files with nothing on any page (2026-12-03).
 */
export function WezdeckProcesses({ sample }: { sample: Sample }) {
  const { t } = useLingui()
  const role = useWezdeckRole()
  const warnFiles = sample.warn_fds
  const warnMiB = sample.warn_rss_mib
  return (
    <div
      id="resource-wezdeck"
      data-testid="wezdeck-processes"
      data-level={sample.level}
      className="grid min-w-0 gap-1 border-t border-brand-edge px-3 py-3 text-meta"
    >
      <div className="inline-flex items-center gap-1.5 text-caption font-medium">
        <Boxes size={15} aria-hidden />
        {t`WezDeck processes`}
      </div>
      {sample.items.map((item) => {
        const files = item.fds
        return (
          <div
            key={item.pid}
            className={`flex min-w-0 justify-between gap-3 tabular-nums ${tone(item.level)}`}
          >
            <span className="min-w-0 truncate">
              {role(item.role)}{' '}
              <span className="text-brand-muted">({item.pid})</span>
            </span>
            <span className="shrink-0">
              {t`${files} files`} · {item.rss_mib} MiB
            </span>
          </div>
        )
      })}
      {sample.items.length === 0 ? (
        <span className="text-brand-muted">{t`No process sample`}</span>
      ) : null}
      <p className="text-brand-muted">
        {t`Warn at ${warnFiles} files or ${warnMiB} MiB`}
      </p>
    </div>
  )
}

/** the per-process tiles: WezDeck's own processes, then inotify per program */
export function HostProcessTiles({
  data,
}: {
  data?: {
    processes?: Sample
    inotify?: InotifyUsage
    auto_dormant?: AutoDormantStatus
  }
}) {
  return (
    <>
      {data?.processes ? <WezdeckProcesses sample={data.processes} /> : null}
      <InotifyUsageTile sample={data?.inotify} />
      <AutoDormantTile status={data?.auto_dormant} />
    </>
  )
}
