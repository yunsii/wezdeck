import { useLingui } from '@lingui/react/macro'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { GlobalBanner } from '#/components/deck/global-banner'
import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { resourceAlerts } from '#/lib/resource-alerts'
import type { ResourceAlert, ResourceSnapshot } from '#/lib/resource-alerts'
import { useLocale } from '#/lib/locale-context'
import { markOwnScroll } from './chat-jump-trace'
import { useConsoleMode, useRemoteState } from './console-mode'
import { useDeviceState } from './device-state'
import { RepoCapacityNotice, capacityWarning } from './repo-links-open'
import { useLoginLeft } from './agent-login'
import { useSessions } from './session-delete-state'
import { useResourceAlertPreview } from './resource-alert-preview'
import { useWezdeckRole } from './wezdeck-processes'

export function HostResourceAlert() {
  const { preview } = useResourceAlertPreview()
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
  // Judge the samples' age at the moment they were fetched, not now: a page
  // back from the background still holds the copy it fetched before, and
  // aging that against the current clock flashed "monitor stale" on every
  // open until the refetch landed (~2.5 s). A monitor that really stopped
  // still shows within one 30 s refetch.
  const alerts = resourceAlerts(query.data, query.dataUpdatedAt)
  const offline = mode === 'remote' && remote.mode === 'host-offline'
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
  const shown = preview?.alerts ?? alerts
  const down = preview?.offline ?? offline
  // a repository near its worktree limit (was the repo header's N/limit):
  // the host's own trouble goes first, one strip at a time
  const sessions = useSessions()
  const capacity = capacityWarning(
    sessions.data?.sessions ?? [],
    sessions.data?.repo_capacity,
  )
  const hostTrouble = down || shown.length > 0
  // the shell's top row (components/deck/global-banner.tsx): it takes room
  // instead of floating over the composer or the tab bar
  return (
    <GlobalBanner
      name="resource"
      show={hostTrouble || Boolean(capacity)}
      onOwnScroll={(page) => markOwnScroll(page, 'keep-place')}
    >
      {hostTrouble || !capacity ? (
        <HostResourceNotice
          alerts={shown}
          offline={down}
          signature={preview?.signature ?? signature}
          preview={preview !== null}
        />
      ) : (
        <RepoCapacityNotice warning={capacity} />
      )}
    </GlobalBanner>
  )
}

// Jump target on the host resources page (`id` on each tile in
// host-resources.tsx). Swap pressure lives in the memory tile; a stale
// monitor has no single tile, so it lands at the top of the page.
function resourceAnchor(source: ResourceAlert['source']) {
  if (source === 'monitor') return undefined
  return `resource-${source === 'swap' ? 'memory' : source}`
}

export function HostResourceNotice({
  alerts,
  offline = false,
  signature,
  preview = false,
}: {
  alerts: ResourceAlert[]
  offline?: boolean
  signature: string
  preview?: boolean
}) {
  const { t } = useLingui()
  const roleName = useWezdeckRole()
  const loginLeft = useLoginLeft()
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
      case 'wezdeck': {
        const role = roleName(alert.role ?? '')
        const files = alert.value ?? 0
        const rss = alert.rssMiB ?? 0
        return t`WezDeck ${role}: ${files} open files, ${rss} MiB`
      }
      case 'inotify': {
        const used = alert.value ?? 0
        const limit = alert.limit ?? 0
        const comm = alert.comm ?? ''
        const count = alert.processes ?? 0
        const held = alert.instances ?? 0
        return comm
          ? t`inotify instances: ${used} / ${limit} (${comm} ×${count} holds ${held})`
          : t`inotify instances: ${used} / ${limit}`
      }
      case 'agent-login':
        return loginLeft(alert.value ?? 0, alert.expired)
      case 'monitor':
        return t`Resource monitor is stale`
    }
  }
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const primary = alerts.at(0)
  if (!offline && !primary) return null
  const critical = !offline && primary?.level === 'crit'
  const tone = critical
    ? 'error'
    : offline || primary?.level === 'warn'
      ? 'warning'
      : 'info'
  const action = (
    <span className="deck-notice-action inline-flex items-center gap-1 px-2 py-1">
      {offline ? t`View connection` : t`View details`}
      <ArrowRight size={14} aria-hidden />
    </span>
  )
  const actionClass =
    'inline-flex min-h-10 shrink-0 items-center justify-center font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand-running'
  return (
    <div
      role="region"
      aria-label={t`Host resource status`}
      data-testid="global-resource-alert"
      data-level={offline ? 'offline' : primary?.level}
      data-preview={preview || undefined}
      className="deck-notice deck-notice-banner"
    >
      <span
        key={signature}
        role={critical ? 'alert' : 'status'}
        className="sr-only"
      >
        {offline
          ? t`Host connection interrupted`
          : primary?.source === 'agent-login'
            ? alertText(primary)
            : critical
              ? t`Critical host resource pressure`
              : primary?.level === 'warn'
                ? t`Host resource warning`
                : t`Resource monitor is stale`}
      </span>
      <NoticeIcon tone={tone} />
      <span className="min-w-0 flex-1 truncate">
        {offline
          ? t`Host connection interrupted`
          : primary
            ? alertText(primary)
            : ''}
        {!offline && alerts.length > 1 ? ` · +${alerts.length - 1}` : ''}
      </span>
      {offline ? (
        <Link
          to="/{-$locale}/console/me/$page"
          params={{ locale: localeParam, page: 'connection' }}
          className={actionClass}
        >
          {action}
        </Link>
      ) : primary?.source === 'agent-login' ? (
        <Link
          to="/{-$locale}/console/me/$page"
          params={{ locale: localeParam, page: 'agents' }}
          hash={primary.agent}
          className={actionClass}
        >
          {action}
        </Link>
      ) : (
        <Link
          to="/{-$locale}/console/host/$page"
          params={{ locale: localeParam, page: 'resources' }}
          hash={primary ? resourceAnchor(primary.source) : undefined}
          className={actionClass}
        >
          {action}
        </Link>
      )}
    </div>
  )
}
