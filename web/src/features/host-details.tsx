// Host resources and controls work locally or on an approved remote device.
// Runtime, input method and WSL bridge details are local-only.
import { useLingui } from '@lingui/react/macro'

import { Led } from '#/components/deck/led'
import type { LedTone } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { SectionHeading } from '#/components/ui/section-heading'
import { Field, FieldList } from '#/components/ui/field'
import { useConsoleMode } from './console-mode'
import { useDeviceState } from './device-state'
import { HostQuickControls } from './host-quick-controls'
import { HostResources } from './host-resources'
import { DiskReclaimControl } from './disk-reclaim-control'
import { runtimeQuery, useRuntimeData } from './console-data'
import {
  ImeDetail,
  formatDuration,
  formatNumber,
  formatTime,
} from './console-shared'

type Check = { name: string; tone: LedTone }

/** the five checks, for the 本机 row's summary and the page's status line */
export function useHostChecks(): Array<Check> {
  const { t } = useLingui()
  const runtime = useRuntimeData()
  const { data, connected, desktopReady, eventReady, loading } = runtime
  const wsl = runtimeQuery(runtime.wsl)
  const wslAdvertised =
    data?.health.capabilities.includes('wsl.status') ?? false
  const tone = (ok: boolean, bad: LedTone = 'waiting'): LedTone =>
    loading ? 'running' : ok ? 'done' : bad
  return [
    { name: t`Local entry`, tone: tone(connected, 'error') },
    ...(data?.health.desktop || data?.entry === 'runtime'
      ? [{ name: t`Windows capabilities`, tone: tone(desktopReady, 'error') }]
      : []),
    { name: t`Event stream`, tone: tone(eventReady) },
    { name: t`Rime collector`, tone: tone(Boolean(data?.rime)) },
    { name: t`Host signals`, tone: tone(Boolean(data?.ime)) },
    {
      name: t`WSL bridge`,
      tone:
        !wslAdvertised && !loading
          ? 'waiting'
          : wsl.isPending
            ? 'running'
            : tone(Boolean(wsl.data?.available), 'error'),
    },
  ]
}

export type HostPageKind = 'resources' | 'controls' | 'status'

export function HostPage({ page }: { page: HostPageKind }) {
  const { t } = useLingui()
  const mode = useConsoleMode()
  const device = useDeviceState()
  if (mode !== 'local' && device.state !== 'approved')
    return (
      <p className="text-caption text-brand-muted">
        {t`Approve this device in Device access to use host controls.`}
      </p>
    )
  if (page === 'status' && mode !== 'local')
    return (
      <p className="text-caption text-brand-muted">{t`Runtime status is available on this computer only`}</p>
    )
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      {page === 'resources' ? (
        <>
          <HostResources />
          <DiskReclaimControl />
        </>
      ) : page === 'controls' ? (
        <HostQuickControls />
      ) : (
        <LocalHostDetails />
      )}
    </div>
  )
}

function LocalHostDetails() {
  const { t } = useLingui()
  const runtime = useRuntimeData()
  const { data, error, loading, refreshAll } = runtime
  const wsl = runtimeQuery(runtime.wsl)
  const wslAdvertised =
    data?.health.capabilities.includes('wsl.status') ?? false
  const checks = useHostChecks()
  const capabilityCount = data?.health.capabilities.length ?? 0
  const none = t`Unavailable`
  const group = (
    title: string,
    rows: Array<[string, string]>,
    footer?: React.ReactNode,
  ) => (
    <section className="grid min-w-0 grid-cols-1 gap-1.5">
      <SectionHeading as="h2" className="bg-brand-deck">
        {title}
      </SectionHeading>
      <FieldList>
        {rows.map(([label, value]) => (
          <Field key={label} label={label} value={value} mono />
        ))}
      </FieldList>
      {footer}
    </section>
  )
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      {error && !loading ? (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-brand-waiting/10 px-3 py-2 text-body">
          <span>{error}</span>
          <Button size="sm" variant="warning" onClick={() => void refreshAll()}>
            {t`Retry`}
          </Button>
        </div>
      ) : null}
      <ul className="flex flex-wrap gap-x-4 gap-y-2 rounded-xl bg-brand-surface px-3.5 py-2.5 text-caption text-brand-muted">
        {checks.map((check) => (
          <li key={check.name} className="inline-flex items-center gap-1.5">
            <Led tone={check.tone} size={9} />
            {check.name}
          </li>
        ))}
      </ul>
      {group(t`Local entry`, [
        [t`Instance`, data?.health.instance_id ?? none],
        [t`Endpoint`, runtime.endpoint ?? 'http://127.0.0.1:35793'],
        [t`Uptime`, formatDuration(data?.health.uptime_ms)],
        [t`Last sample`, formatTime(data?.health.observed_at)],
      ])}
      {group(
        t`Input method`,
        [
          [t`Input method`, data?.ime?.mode ?? none],
          [
            t`Today`,
            formatNumber(data?.rime?.today_chars ?? data?.rime?.chars),
          ],
          [
            t`Today events`,
            formatNumber(data?.rime?.today_events ?? data?.rime?.events),
          ],
          [t`All time`, formatNumber(data?.rime?.chars)],
          [t`Latest`, formatTime(data?.rime?.last_ts)],
        ],
        <p className="px-1 text-meta text-brand-label">
          <ImeDetail ime={data?.ime} />
        </p>,
      )}
      {group(t`WSL bridge`, [
        [
          t`Status`,
          !wslAdvertised
            ? t`Not on this Runtime`
            : wsl.data?.available
              ? t`Ready`
              : none,
        ],
        [t`Socket`, wsl.data?.socket || none],
        [t`Process`, wsl.data?.pid ? String(wsl.data.pid) : none],
      ])}
      <Disclosure
        className="overflow-hidden rounded-xl bg-brand-surface"
        triggerClassName="min-h-11 px-3 text-body font-medium"
        title={t`Capabilities (${capabilityCount})`}
      >
        <p className="px-3 pb-3 font-mono text-meta leading-relaxed break-words text-brand-muted">
          {data?.health.capabilities.join('  ') || none}
        </p>
      </Disclosure>
    </div>
  )
}
