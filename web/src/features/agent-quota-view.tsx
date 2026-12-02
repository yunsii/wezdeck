// Quota on 我的 › 智能体: the row's one-word summary and the detail's
// section (rules in agent-quota.ts, sources in native agent_quota.go).
import { useLingui } from '@lingui/react/macro'

import { Field, FieldList } from '#/components/ui/field'
import { useLocale } from '#/lib/locale-context'
import { cn } from '#/lib/utils'
import type { AgentQuota } from './agent-profiles'
import { formatUSD, liveWindows, quotaSummary } from './agent-quota'
import type { QuotaTone } from './agent-quota'
import { formatAgo } from './tickets-view'

const TONE: Record<QuotaTone, string> = {
  error: 'text-status-error',
  warn: 'text-status-waiting',
  muted: 'text-brand-muted',
}

function useWindowLabel() {
  const { t } = useLingui()
  return (window: string, long = false) => {
    if (!long) return window === 'total' ? t`Total` : window
    switch (window) {
      case '5h':
        return t`5-hour window`
      case '1d':
        return t`Daily limit`
      case '7d':
        return t`Weekly limit`
      case '30d':
        return t`Monthly limit`
      case 'total':
        return t`Total quota`
      default:
        return window
    }
  }
}

/** a row's quota at a glance: "5h 剩 94%", "额度受限", "$4.50" */
export function QuotaChip({ quota }: { quota?: AgentQuota }) {
  const { t } = useLingui()
  const label = useWindowLabel()
  const summary = quotaSummary(quota, Date.now() / 1000)
  if (!summary) return null
  let text = ''
  switch (summary.kind) {
    case 'blocked':
      text = t`Quota hit`
      break
    case 'window': {
      const window = label(summary.window)
      const left = summary.left
      text = t`${window} ${left}% left`
      break
    }
    case 'usd':
      text = formatUSD(summary.amount)
      break
    case 'failed':
      text = t`Call failed`
      break
  }
  return (
    <span
      data-live
      data-testid="agent-quota-chip"
      className={cn(
        'shrink-0 text-meta whitespace-nowrap tabular-nums',
        TONE[summary.tone],
      )}
    >
      {text}
    </span>
  )
}

/** the detail's 额度 rows; tap a row to copy it like any Field */
export function QuotaFields({ id, quota }: { id: string; quota?: AgentQuota }) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const label = useWindowLabel()
  const now = Date.now()
  const ago = (sec?: number) =>
    sec ? formatAgo(new Date(sec * 1000).toISOString(), now, locale) : ''
  if (!quota)
    return (
      <p
        className="px-1 text-caption text-brand-muted"
        data-testid="agent-quota-none"
      >
        {id === 'claude_kimi' || id === 'codex' || id === 'grok'
          ? t`This agent reports no quota. A call that fails on a limit shows here.`
          : t`No quota reported yet. It appears after this agent's next turn.`}
      </p>
    )
  const rows: Array<{ label: string; value: string }> = []
  for (const window of liveWindows(quota, now / 1000)) {
    const used = Math.round(window.used_percent)
    const when = ago(window.resets_at)
    rows.push({
      label: label(window.window, true),
      value: window.reset
        ? t`Reset · 0% used`
        : when
          ? t`${used}% used · resets ${when}`
          : t`${used}% used`,
    })
  }
  if (typeof quota.remaining_usd === 'number')
    rows.push({ label: t`Remaining`, value: formatUSD(quota.remaining_usd) })
  if (
    typeof quota.today_usd === 'number' ||
    typeof quota.today_requests === 'number'
  ) {
    const requests = quota.today_requests ?? 0
    const spend = formatUSD(quota.today_usd ?? 0)
    rows.push({ label: t`Today`, value: t`${requests} requests · ${spend}` })
  }
  if (quota.plan) rows.push({ label: t`Billing plan`, value: quota.plan })
  if (quota.error) {
    const reason = quota.error
    rows.push({ label: t`Quota query`, value: t`Failed: ${reason}` })
  }
  if (quota.last_error) {
    const when = ago(quota.last_error_at)
    const text = quota.last_error
    rows.push({
      label: quota.last_error_quota ? t`Quota hit` : t`Last call failed`,
      value: when ? `${text} · ${when}` : text,
    })
  }
  const source =
    quota.source === 'gateway'
      ? t`From the gateway's usage API`
      : quota.source === 'statusline'
        ? t`From the CLI status line`
        : t`From the latest conversation`
  const updated = ago(quota.at)
  return (
    <div className="grid gap-1.5" data-testid="agent-quota">
      {rows.length > 0 ? (
        <FieldList>
          {rows.map((row) => (
            <Field key={row.label} label={row.label} value={row.value} />
          ))}
        </FieldList>
      ) : null}
      <p className="px-1 text-meta text-brand-label">
        {updated ? `${source} · ${updated}` : source}
      </p>
    </div>
  )
}
