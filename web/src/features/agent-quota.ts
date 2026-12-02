// What 我的 › 智能体 says about an agent's quota (host: agent_quota.go).
// Pure, so the row summary and the detail read the same rules.
import type { AgentQuota, AgentQuotaWindow } from './agent-profiles'

/** a window whose reset time has passed starts again from zero */
export function liveWindows(
  quota: AgentQuota | undefined,
  nowSec: number,
): Array<AgentQuotaWindow & { reset: boolean }> {
  return (quota?.windows ?? []).map((window) => {
    const reset = Boolean(window.resets_at && window.resets_at <= nowSec)
    return { ...window, used_percent: reset ? 0 : window.used_percent, reset }
  })
}

export type QuotaTone = 'error' | 'warn' | 'muted'

export type QuotaSummary =
  /** the latest call hit a limit / plan / balance error */
  | { kind: 'blocked'; tone: 'error' }
  /** the tightest window */
  | { kind: 'window'; window: string; left: number; tone: QuotaTone }
  | { kind: 'usd'; amount: number; tone: 'muted' }
  /** the latest call failed for another reason */
  | { kind: 'failed'; tone: 'warn' }

const toneOf = (used: number): QuotaTone =>
  used >= 90 ? 'error' : used >= 75 ? 'warn' : 'muted'

/** the one thing a list row shows, most urgent first; null: nothing known */
export function quotaSummary(
  quota: AgentQuota | undefined,
  nowSec: number,
): QuotaSummary | null {
  if (!quota) return null
  if (quota.last_error && quota.last_error_quota)
    return { kind: 'blocked', tone: 'error' }
  const windows = liveWindows(quota, nowSec)
  if (windows.length > 0) {
    const tightest = windows.reduce((a, b) =>
      b.used_percent > a.used_percent ? b : a,
    )
    return {
      kind: 'window',
      window: tightest.window,
      left: Math.max(0, Math.round(100 - tightest.used_percent)),
      tone: toneOf(tightest.used_percent),
    }
  }
  if (typeof quota.remaining_usd === 'number')
    return { kind: 'usd', amount: quota.remaining_usd, tone: 'muted' }
  if (quota.last_error) return { kind: 'failed', tone: 'warn' }
  return null
}

export function formatUSD(amount: number) {
  return `$${amount.toFixed(2)}`
}
