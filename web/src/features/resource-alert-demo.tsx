import { useEffect, useState } from 'react'

import { Button } from '#/components/ui/button'
import type { ResourceAlert } from '#/lib/resource-alerts'
import { useLocale } from '#/lib/locale-context'
import { useResourceAlertPreview } from './resource-alert-preview'

type Scenario = 'ok' | 'warn' | 'crit' | 'offline' | 'login' | 'many'

const scenarios: Record<Scenario, ResourceAlert[]> = {
  ok: [],
  warn: [{ source: 'cpu', level: 'warn', value: 12, cpus: 20 }],
  crit: [{ source: 'memory', level: 'crit', value: 94 }],
  offline: [],
  login: [
    {
      source: 'agent-login',
      level: 'warn',
      value: 60 * 3_600_000,
      agent: 'claude',
    },
  ],
  many: [
    { source: 'memory', level: 'warn', value: 88 },
    { source: 'cpu', level: 'warn', value: 12, cpus: 20 },
  ],
}

const labels: Record<Scenario, { zh: string; en: string }> = {
  ok: { zh: '正常', en: 'Healthy' },
  warn: { zh: 'CPU 警告', en: 'CPU warning' },
  crit: { zh: '内存严重', en: 'Critical memory' },
  offline: { zh: '主机离线', en: 'Host offline' },
  login: { zh: '登录将过期', en: 'Login expiring' },
  many: { zh: '多告警', en: 'Multiple alerts' },
}

/** Global host alert states, rendered with the production notice component. */
export function ResourceAlertDemo() {
  const { locale } = useLocale()
  const { setPreview } = useResourceAlertPreview()
  const [state, setState] = useState<Scenario>('ok')
  useEffect(() => {
    setPreview({ alerts: [], offline: false, signature: 'demo:ok' })
    return () => setPreview(null)
  }, [setPreview])
  const show = (next: Scenario) => {
    setState(next)
    setPreview({
      alerts: scenarios[next],
      offline: next === 'offline',
      signature: `demo:${next}`,
    })
  }
  return (
    <div className="grid gap-2">
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label={locale === 'zh' ? '资源告警状态' : 'Resource alert states'}
      >
        {(Object.keys(labels) as Scenario[]).map((key) => (
          <Button
            key={key}
            variant="plain"
            type="button"
            aria-pressed={state === key}
            onClick={() => show(key)}
            className="rounded-full bg-brand-surface px-3 py-1 text-caption"
          >
            {labels[key][locale === 'zh' ? 'zh' : 'en']}
          </Button>
        ))}
      </div>
    </div>
  )
}
