import { useLingui } from '@lingui/react/macro'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { Link } from '@tanstack/react-router'
import { Button } from '#/components/ui/button'

export function SessionStaleNotice({
  staleAt,
  message,
}: {
  staleAt: string
  message?: string
}) {
  const { t } = useLingui()
  return (
    <p role="status" data-testid="session-stale" className="deck-notice">
      <NoticeIcon tone="warning" />
      <span className="min-w-0 break-words">
        {t`Can't get the latest from the host, showing ${staleAt}:`}{' '}
        {message ?? t`this device is offline`}
      </span>
    </p>
  )
}

export function SessionInputUnavailable({
  onRecover,
  recovering,
  dormant = false,
  dormantReason,
}: {
  onRecover?: () => void
  recovering: boolean
  dormant?: boolean
  /** set when the relay put it to sleep under pressure, e.g. "inotify 120/128" */
  dormantReason?: string
}) {
  const { t } = useLingui()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-meta text-brand-label">
        {onRecover
          ? dormant
            ? dormantReason
              ? t`Dormant (put to sleep under resource pressure: ${dormantReason}). Sending a message starts it.`
              : t`Dormant since the host restarted. Sending a message starts it.`
            : t`The agent is no longer running in this terminal.`
          : t`This conversation is read-only.`}
      </p>
      {onRecover ? (
        <Button type="button" disabled={recovering} onClick={onRecover}>
          {recovering ? t`Resuming conversation…` : t`Resume this conversation`}
        </Button>
      ) : null}
    </div>
  )
}

export function SessionBlockedNotice({
  blocked,
  approved,
  locale,
}: {
  blocked: string
  approved: boolean
  locale: 'zh' | 'en'
}) {
  const { t } = useLingui()
  return (
    <p className="text-meta text-brand-muted">
      {blocked}{' '}
      {!approved ? (
        <Link
          to="/{-$locale}/console/me/$page"
          params={{
            locale: locale === 'en' ? undefined : locale,
            page: 'writing',
          }}
          className="text-status-running"
        >
          {t`Open settings`}
        </Link>
      ) : null}
    </p>
  )
}
