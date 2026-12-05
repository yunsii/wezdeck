// 用量 (我的 page): today's Cloudflare usage of the phone link against the
// Workers Free limits — Worker requests, relay Durable Object requests and
// duration, WebSocket messages — plus the billing rules in plain words.
// Data: /relay/usage (relay/usage.ts), refreshed by the Worker every 5
// minutes. Over a limit, that kind of call fails until 08:00 Beijing time;
// nothing is ever billed on the Free plan.
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'

import { remoteLink } from '#/lib/remote-link'
import { cn } from '#/lib/utils'
import { useAgo } from './tickets-view'
import { Disclosure } from '#/components/ui/disclosure'
import { SkeletonFrame, SkeletonLine } from '#/components/deck/list-skeleton'

const fmt = (n: number) => n.toLocaleString('zh-CN')

// a meter's three parts, shared with its skeleton
const METER_HEAD = 'flex items-baseline justify-between gap-3 text-body'
const METER_TRACK = 'h-1.5 overflow-hidden rounded-full bg-(--meter-track)'
const METER_HINT = 'text-meta text-brand-label'

function Meter({
  label,
  used,
  limit,
  unit = '',
  format = fmt,
  hint,
}: {
  label: string
  used: number | null
  limit: number
  unit?: string
  /** how used / limit read (default: a grouped number) */
  format?: (n: number) => string
  hint?: string
}) {
  const share = used === null ? 0 : Math.min(100, (used / limit) * 100)
  const fill =
    share >= 90
      ? 'bg-brand-error'
      : share >= 75
        ? 'bg-brand-waiting'
        : 'bg-brand-running'
  return (
    <div className="grid gap-1" data-testid="usage-meter">
      {/* the name may wrap, the numbers never: proportional digits in the
          body font (monospace was too wide and broke "1,031 / 100,000"),
          the used share in ink, the unit once */}
      <div className={METER_HEAD}>
        <span className="min-w-0">{label}</span>
        <span className="shrink-0 whitespace-nowrap text-brand-label tabular-nums">
          <span className="text-brand-text">
            {used === null ? '—' : format(used)}
          </span>{' '}
          / {format(limit)}
          {unit}
        </span>
      </div>
      <div className={METER_TRACK} aria-hidden>
        <div
          className={cn('h-full rounded-full', fill)}
          style={{ width: `${Math.max(share, used ? 1 : 0)}%` }}
        />
      </div>
      {hint ? <p className={METER_HINT}>{hint}</p> : null}
    </div>
  )
}

/** the card's first load: three meters in Meter's own geometry — the name
 *  and numbers line, the empty track, a hint line (docs/web-ux.md §8) */
function UsageSkeleton() {
  return (
    <SkeletonFrame className="grid gap-3">
      {['w-2/5', 'w-1/2', 'w-1/3'].map((width) => (
        <div key={width} data-skeleton-row className="grid gap-1">
          <div className={METER_HEAD}>
            <SkeletonLine style="min-w-0 flex-1 text-body" width={width} />
            <SkeletonLine style="text-body" width="w-24" />
          </div>
          <div className={METER_TRACK} aria-hidden />
          <SkeletonLine style={METER_HINT} width="w-3/4" />
        </div>
      ))}
    </SkeletonFrame>
  )
}

/**
 * the relay object is billed at a fixed 128 MB, which Cloudflare's own pricing
 * examples count as 0.128 GB (decimal: "seconds * 128 MB / 1 GB"), so
 * GB-s ÷ 0.128 = seconds active; 13,000 GB-s a day ≈ 28.2 h
 */
const RELAY_GB = 0.128

/** seconds as people say them: 9 秒 / 12 分钟 / 28.9 小时 */
function useDuration() {
  const { t } = useLingui()
  return (gbs: number) => {
    const s = gbs / RELAY_GB
    if (s < 60) {
      const n = Math.round(s)
      return t`${n} s`
    }
    if (s < 3600) {
      const n = Math.round(s / 60)
      return t`${n} min`
    }
    const n = (s / 3600).toFixed(1)
    return t`${n} h`
  }
}

export function UsageCard() {
  const { t } = useLingui()
  const ago = useAgo()
  const duration = useDuration()
  const usage = useQuery({
    queryKey: ['remote', 'usage'],
    enabled: typeof window !== 'undefined' && Boolean(remoteLink.token()),
    staleTime: 60_000,
    refetchInterval: 300_000,
    queryFn: () => remoteLink.usage(),
  })
  if (usage.isPending) return <UsageSkeleton />
  if (usage.isError)
    return <p className="text-body text-status-error">{usage.error.message}</p>
  const u = usage.data
  const doUnit = u.durableObject
  const billableIn = doUnit.wsIn === null ? null : Math.ceil(doUnit.wsIn / 20)
  const at = ago(u.at)
  const day = u.day
  const missing = u.errors.join('; ')
  const wsIn = fmt(doUnit.wsIn ?? 0)
  const wsOut = fmt(doUnit.wsOut ?? 0)
  const billable = fmt(billableIn ?? 0)
  const other = fmt(doUnit.otherRequests ?? 0)
  const usedGbs = fmt(doUnit.durationGbs ?? 0)
  const freeGbs = fmt(u.limits.doDurationGbsPerDay)
  const freeTime = duration(u.limits.doDurationGbsPerDay)
  return (
    <div className="grid gap-3">
      {u.analytics === 'unconfigured' ? (
        <p className="rounded-card bg-brand-waiting/10 px-3 py-2 text-caption">
          {t`Not connected yet: the Worker needs a read-only Cloudflare analytics token (secrets CF_ACCOUNT_ID and CF_ANALYTICS_TOKEN, permission "Account Analytics: Read").`}
        </p>
      ) : null}
      {u.errors.length ? (
        <p className="rounded-card bg-brand-waiting/10 px-3 py-2 text-meta break-all">
          {t`Some numbers are missing: ${missing}`}
        </p>
      ) : null}
      <Meter
        label={t`Worker requests`}
        used={u.worker.requests}
        limit={u.limits.workerRequestsPerDay}
        hint={t`Pages, the relay handshake and the usage check; static files are free.`}
      />
      <Meter
        label={t`Relay requests (Durable Object)`}
        used={doUnit.requests}
        limit={u.limits.doRequestsPerDay}
        hint={
          billableIn === null
            ? undefined
            : t`Counted: ${other} calls + ${wsIn} incoming WebSocket messages ÷ 20 (≈ ${billable}); ${wsOut} outgoing messages are free.`
        }
      />
      <Meter
        label={t`Relay duration`}
        used={doUnit.durationGbs}
        limit={u.limits.doDurationGbsPerDay}
        format={duration}
        hint={t`Time the relay was actually handling messages; while idle it hibernates and is not counted.`}
      />
      <p className="text-meta text-brand-label">
        {t`Today (UTC) ${day}, updated ${at}. Limits reset at 08:00 Beijing time; going over only fails that kind of call until then, nothing is billed.`}
      </p>
      <Disclosure
        className="text-caption text-brand-muted"
        triggerClassName="min-h-9 text-caption font-normal text-brand-text"
        title={t`How the WebSocket is billed`}
      >
        <ul className="mt-1.5 grid list-disc gap-1 pl-4">
          <li>{t`Opening the connection is one request.`}</li>
          <li>
            {t`Every 20 messages the relay receives count as one request; messages it sends and protocol pings are free.`}
          </li>
          <li>
            {t`Time counts only while the relay is busy; between messages it hibernates and costs nothing, even with a device connected.`}
          </li>
          <li>
            {t`Cloudflare measures that time in GB-s: memory in GB × seconds running. The relay is billed at 128 MB, so each second counts as 0.128 GB-s; ${freeGbs} GB-s free a day is about ${freeTime}. Used today: ${usedGbs} GB-s.`}
          </li>
          <li>
            {t`A direct WebRTC link skips the relay entirely and costs nothing.`}
          </li>
        </ul>
      </Disclosure>
    </div>
  )
}
