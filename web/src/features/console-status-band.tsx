// Desktop diagnostics strip for the console shell (the local entry's health,
// the Windows capabilities behind it, and the browser slot).
import { useLingui } from '@lingui/react/macro'

import { runtimeQuery, useRuntimeData } from './console-data'
import { formatDuration, formatTime } from './console-shared'
import { RECENT_START_MS } from './runtime-restart'

/**
 * The browser slot, by its backend (docs/browser-debug.md): ego → whether Ego
 * was last seen alive; cdp → the debug Chrome's port when it answers. The
 * other side is off on purpose, so nothing is shown for it.
 */
function BrowserSlotStatus() {
  const { t } = useLingui()
  const runtime = useRuntimeData()
  const slot = runtimeQuery(runtime.browser).data
  const chrome = runtime.data?.chrome
  if (slot?.backend === 'ego')
    return (
      <span className="ml-auto font-mono text-brand-label">
        Ego
        <span
          className={slot.ego_alive ? 'text-status-done' : 'text-brand-label'}
        >
          {' '}
          {slot.ego_alive ? t`Running` : t`Not running`}
        </span>
      </span>
    )
  if (!chrome?.alive) return null
  return (
    <a
      href={'http://127.0.0.1:' + chrome.port + '/json/version'}
      target="_blank"
      rel="noreferrer"
      className="ml-auto font-mono text-brand-label hover:text-brand-text"
    >
      CDP {chrome.port}
      <span className="text-status-done"> {t`Ready`}</span>
    </a>
  )
}

export function StatusBand() {
  const { t } = useLingui()
  const { data, connected, desktopReady } = useRuntimeData()
  return (
    <div className="flex h-full flex-nowrap items-center gap-x-4 overflow-hidden px-3 text-meta whitespace-nowrap">
      <span className="text-brand-label">
        {t`Last sample`}{' '}
        <strong className="font-mono font-medium text-brand-text">
          {formatTime(data?.health.observed_at)}
        </strong>
      </span>
      <span className="text-brand-label">
        {t`Uptime`}{' '}
        <strong className="font-mono font-medium text-brand-text">
          {formatDuration(data?.health.uptime_ms)}
        </strong>
        {connected &&
        data?.health.uptime_ms !== undefined &&
        data.health.uptime_ms < RECENT_START_MS ? (
          <span
            data-testid="runtime-recent-start"
            title={t`The local entry started a few minutes ago (a release or a runtime sync restarts it)`}
            className="ml-1.5 text-status-waiting"
          >
            {t`just restarted`}
          </span>
        ) : null}
      </span>
      {connected && !desktopReady ? (
        <span
          data-testid="desktop-unavailable"
          title={t`The Windows Runtime does not answer: input method, focusing a terminal and opening VS Code wait for it; sessions and tickets keep working`}
          className="text-status-waiting"
        >
          {t`Windows capabilities unavailable`}
        </span>
      ) : null}
      <BrowserSlotStatus />
    </div>
  )
}
