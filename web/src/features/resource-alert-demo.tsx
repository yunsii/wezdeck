import { useState } from 'react'

import { Button } from '#/components/ui/button'
import type { ResourceAlert } from '#/lib/resource-alerts'
import { HostResourceNotice } from './host-resource-alert'

/** Global host alert states, rendered with the production notice component. */
export function ResourceAlertDemo() {
  const [state, setState] = useState<
    'ok' | 'warn' | 'crit' | 'offline' | 'many'
  >('warn')
  const scenarios: Record<typeof state, ResourceAlert[]> = {
    ok: [],
    warn: [{ source: 'cpu', level: 'warn', value: 12, cpus: 20 }],
    crit: [{ source: 'memory', level: 'crit', value: 94 }],
    offline: [],
    many: [
      { source: 'memory', level: 'warn', value: 88 },
      { source: 'cpu', level: 'warn', value: 12, cpus: 20 },
    ],
  }
  const labels: Record<typeof state, string> = {
    ok: '正常',
    warn: 'CPU 警告',
    crit: '内存严重',
    offline: '主机离线',
    many: '多告警',
  }
  return (
    <div className="grid gap-2">
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label="资源告警状态"
      >
        {(Object.keys(labels) as Array<typeof state>).map((key) => (
          <Button
            key={key}
            variant="plain"
            type="button"
            aria-pressed={state === key}
            onClick={() => setState(key)}
            className="rounded-full bg-brand-surface px-3 py-1 text-caption"
          >
            {labels[key]}
          </Button>
        ))}
      </div>
      <div className="relative min-h-14 overflow-hidden rounded-xl border border-brand-edge bg-brand-deck">
        <HostResourceNotice
          alerts={scenarios[state]}
          offline={state === 'offline'}
          signature={state}
          floating={false}
        />
      </div>
    </div>
  )
}
