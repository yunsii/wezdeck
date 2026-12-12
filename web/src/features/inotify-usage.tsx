import { useLingui } from '@lingui/react/macro'
import { Eye, Moon } from 'lucide-react'
import { Link } from '@tanstack/react-router'

import { useLocale } from '#/lib/locale-context'
import type { AutoDormantStatus, InotifyUsage } from '#/lib/resource-alerts'

const tone = (level: string) =>
  level === 'crit'
    ? 'text-status-error'
    : level === 'warn'
      ? 'text-status-waiting'
      : ''

/**
 * inotify instances per user (host.resources `inotify`). Dev servers and
 * agents share fs.inotify.max_user_instances; boot-restored agent panes once
 * held 120 of 128 and `next dev` died with "Too many open files"
 * (2026-12-12). Naming the biggest programs says what to close.
 */
export function InotifyUsageTile({ sample }: { sample?: InotifyUsage }) {
  const { t } = useLingui()
  // older hosts omit it; a host without procfs reports no limit
  if (!sample || sample.limit <= 0) return null
  const used = sample.used
  const limit = sample.limit
  const warnAt = Math.ceil((limit * sample.warn_pct) / 100)
  return (
    <div
      id="resource-inotify"
      data-testid="inotify-usage"
      data-level={sample.level}
      className="grid min-w-0 gap-1 border-t border-brand-edge px-3 py-3 text-meta"
    >
      <div className="flex min-w-0 items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 text-caption font-medium">
          <Eye size={15} aria-hidden />
          {t`inotify instances`}
        </span>
        <span className={`shrink-0 tabular-nums ${tone(sample.level)}`}>
          {used} / {limit}
        </span>
      </div>
      {sample.top.map((group) => {
        const count = group.processes
        return (
          <div
            key={group.comm}
            className="flex min-w-0 justify-between gap-3 tabular-nums"
          >
            <span className="min-w-0 truncate">
              {group.comm} <span className="text-brand-muted">×{count}</span>
            </span>
            <span className="shrink-0">{group.instances}</span>
          </div>
        )
      })}
      <p className="text-brand-muted">{t`Warn at ${warnAt}`}</p>
    </div>
  )
}

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const idleText = (min: number) =>
  min >= 60
    ? `${Math.floor(min / 60)}h${min % 60 ? `${min % 60}m` : ''}`
    : `${min}m`

/**
 * Auto dormancy (session_auto_dormant.go): the current pressure tier and
 * the sessions put to sleep — which one, at which tier, why, how long it
 * had been idle and its payoff score. A slept session resumes when a
 * message is sent to it.
 */
export function AutoDormantTile({ status }: { status?: AutoDormantStatus }) {
  const { t } = useLingui()
  const { locale: current } = useLocale()
  if (!status?.config) return null
  const locale = current === 'en' ? undefined : current
  const tierLabel = (tier: string) =>
    tier === 'critical' ? t`critical` : tier === 'tight' ? t`tight` : t`ok`
  const tightIdle = idleText(status.config.tight_idle_min)
  const criticalIdle = idleText(status.config.critical_idle_min)
  const tier = tierLabel(status.tier)
  return (
    <div
      id="resource-auto-dormant"
      data-testid="auto-dormant"
      data-enabled={status.enabled}
      data-tier={status.tier}
      className="grid min-w-0 gap-1 border-t border-brand-edge px-3 py-3 text-meta"
    >
      <div className="flex min-w-0 items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 text-caption font-medium">
          <Moon size={15} aria-hidden />
          {t`Auto sleep`}
        </span>
        <span
          className={`shrink-0 ${tone(status.tier === 'critical' ? 'crit' : status.tier === 'tight' ? 'warn' : '')}`}
        >
          {status.enabled ? t`Pressure: ${tier}` : t`Off`}
        </span>
      </div>
      {status.reasons ? (
        <p className="text-brand-muted">{status.reasons}</p>
      ) : null}
      {status.recent.map((event) => {
        const name = event.title || event.id.slice(0, 8)
        const eventTier = tierLabel(event.tier)
        const idle = idleText(event.idle_min)
        const score = event.score.toFixed(1)
        return (
          <div key={`${event.id}-${event.at}`} className="grid min-w-0 gap-0.5">
            <div className="flex min-w-0 justify-between gap-3 tabular-nums">
              <Link
                to="/{-$locale}/console/sessions/$id"
                params={{ locale, id: event.id }}
                className="min-w-0 truncate"
              >
                {name}
              </Link>
              <span className="shrink-0 text-brand-muted">
                {clock(event.at)}
              </span>
            </div>
            <span className="min-w-0 truncate text-brand-muted tabular-nums">
              {t`${eventTier} · idle ${idle} · score ${score}`} ·{' '}
              {event.reasons}
            </span>
          </div>
        )
      })}
      <p className="text-brand-muted">
        {status.enabled
          ? t`Tight: sleeps sessions idle ${tightIdle}+; critical: idle ${criticalIdle}+. Best payoff (idle time × inotify and memory) first, until the tier drops. A sent message resumes it.`
          : t`Off on this host (WEZDECK_AUTO_DORMANT=0).`}
      </p>
    </div>
  )
}
