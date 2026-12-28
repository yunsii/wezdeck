import { useLingui } from '@lingui/react/macro'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { Link } from '@tanstack/react-router'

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

/**
 * A read-only session. A resumable one (dormant, or its agent exited) has
 * no 恢复 button: sending a message resumes it (resumeDormantForSend).
 */
export function SessionInputUnavailable({
  resumable,
  gone = false,
  dormant = false,
  dormantReason,
}: {
  resumable: boolean
  /** the session's directory was deleted (host checkout_gone.go) */
  gone?: boolean
  dormant?: boolean
  /** set when the relay put it to sleep under pressure, e.g. "tight: inotify 120/128" */
  dormantReason?: string
}) {
  const { t } = useLingui()
  return (
    <p role="status" className="text-meta text-brand-label">
      {!resumable
        ? gone
          ? t`This session's directory was deleted, so it cannot continue here. Start a new session in the current repository.`
          : t`This conversation is read-only.`
        : !dormant
          ? t`The agent is no longer running in this terminal. Sending a message starts it.`
          : dormantReason
            ? t`Dormant (resource pressure: ${dormantReason}). Sending a message starts it.`
            : t`Dormant (since the host restarted). Sending a message starts it.`}
    </p>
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
