import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, ArrowRight, CircleHelp } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { resourceAlerts } from '#/lib/resource-alerts'
import type { ResourceAlert, ResourceSnapshot } from '#/lib/resource-alerts'
import { useLocale } from '#/lib/locale-context'
import { useConsoleMode, useRemoteState } from './console-mode'
import { useDeviceState } from './device-state'

export function HostResourceAlert() {
  const { t } = useLingui()
  const alertText = (alert: ResourceAlert) => {
    const gib = ((alert.value ?? 0) / 1024 ** 3).toFixed(1)
    const pct = Math.round(alert.value ?? 0)
    const load = (alert.value ?? 0).toFixed(1)
    const cpus = alert.cpus ?? 0
    switch (alert.source) {
      case 'system-disk':
        return t`System disk is low: ${gib} GiB free`
      case 'wsl-disk':
        return t`WSL disk is low: ${gib} GiB free`
      case 'memory':
        return t`WSL memory pressure: ${pct}% used`
      case 'swap':
        return t`WSL swap pressure: ${pct}% used`
      case 'cpu':
        return t`WSL CPU load: ${load} / ${cpus}`
      case 'monitor':
        return t`Resource monitor is stale`
    }
  }
  const { locale } = useLocale()
  const mode = useConsoleMode()
  const remote = useRemoteState()
  const device = useDeviceState()
  const reachable =
    mode === 'local' ||
    ((remote.mode === 'websocket' || remote.mode === 'webrtc') &&
      device.state === 'approved')
  const query = useQuery({
    queryKey: ['host.resources'],
    queryFn: async () => (await hostRead('host.resources')) as ResourceSnapshot,
    enabled: reachable,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  })
  const alerts = resourceAlerts(query.data, Date.now())
  const offline = mode === 'remote' && remote.mode === 'host-offline'
  const primary = alerts.at(0)
  const signature = offline
    ? 'offline'
    : alerts.map(({ source, level }) => `${source}:${level}`).join(',')
  const previous = useRef('')
  useEffect(() => {
    if (signature === previous.current) return
    trace('resource-alert', {
      from: previous.current || 'ok',
      to: signature || 'ok',
      count: alerts.length,
    })
    previous.current = signature
  }, [signature, alerts.length])
  if (!offline && !primary) return null
  const critical = !offline && primary?.level === 'crit'
  const color = critical
    ? 'border-brand-error/40 bg-brand-error/15 text-brand-error'
    : primary?.level === 'warn'
      ? 'border-brand-waiting/40 bg-brand-waiting/15 text-brand-text'
      : 'border-brand-edge bg-brand-surface text-brand-label'
  return (
    <div
      role="region"
      aria-label={t`Host resource status`}
      data-testid="global-resource-alert"
      data-level={offline ? 'offline' : primary?.level}
      className={`flex min-h-11 min-w-0 items-center gap-2 border-t px-3 text-caption ${color}`}
    >
      <span
        key={signature}
        role={critical ? 'alert' : 'status'}
        className="sr-only"
      >
        {offline
          ? t`Host connection interrupted`
          : critical
            ? t`Critical host resource pressure`
            : primary?.level === 'warn'
              ? t`Host resource warning`
              : t`Resource monitor is stale`}
      </span>
      {offline || primary?.level === 'unknown' ? (
        <CircleHelp size={17} aria-hidden className="shrink-0" />
      ) : (
        <AlertTriangle size={17} aria-hidden className="shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">
        {offline
          ? t`Host connection interrupted`
          : primary
            ? alertText(primary)
            : ''}
        {!offline && alerts.length > 1 ? ` · +${alerts.length - 1}` : ''}
      </span>
      <Link
        to="/{-$locale}/console/me/$page"
        params={{
          locale: locale === 'en' ? undefined : locale,
          page: offline ? 'connection' : 'host',
        }}
        className="inline-flex min-h-10 shrink-0 items-center gap-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand-running"
      >
        {offline ? t`View connection` : t`View host`}
        <ArrowRight size={15} aria-hidden />
      </Link>
    </div>
  )
}
