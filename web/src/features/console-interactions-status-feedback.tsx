import { useEffect, useState } from 'react'

import { Button } from '#/components/ui/button'
import { useLocale } from '#/lib/locale-context'
import { PageError } from './console-page-error'
import { DetailTitle } from '#/components/deck/detail-header'
import { ForegroundSyncStatus } from './foreground-sync'
import { useResourceAlertPreview } from './resource-alert-preview'
import type { ResourceAlertPreview } from './resource-alert-preview'
import { SessionStaleNotice } from './session-detail-notices'

const syncStates = [
  {
    phase: 'silent',
    zh: '静默（同步中/已同步）',
    en: 'Silent (syncing/synced)',
  },
  { phase: 'failed', zh: '同步失败', en: 'Sync failed' },
] as const

function memoryPreview(critical: boolean): ResourceAlertPreview {
  const level = critical ? 'crit' : 'warn'
  return {
    alerts: [{ level, source: 'memory', value: critical ? 96 : 84 }],
    offline: false,
    signature: `demo:status-feedback:${level}`,
  }
}

export function StatusFeedbackDemo() {
  const { locale } = useLocale()
  const [phase, setPhase] =
    useState<(typeof syncStates)[number]['phase']>('silent')
  const [critical, setCritical] = useState(false)
  const [renderFailed, setRenderFailed] = useState(true)
  const { setPreview } = useResourceAlertPreview()
  useEffect(() => {
    setPreview(memoryPreview(false))
    return () => setPreview(null)
  }, [setPreview])

  return (
    <div className="grid gap-4">
      <div>
        <div className="flex flex-wrap gap-2">
          {syncStates.map(({ phase: state, ...label }) => (
            <Button
              key={state}
              type="button"
              size="sm"
              variant="outline"
              aria-pressed={phase === state}
              onClick={() => setPhase(state)}
            >
              {label[locale === 'zh' ? 'zh' : 'en']}
            </Button>
          ))}
        </div>
        {/* the session header's title: a failed sync takes the subtitle */}
        <div className="mt-2 flex items-center gap-2.5 rounded-card bg-brand-surface px-3 py-2">
          <DetailTitle
            title="修复登录问题"
            subtitle={
              phase === 'failed' ? (
                <ForegroundSyncStatus
                  kind="detail"
                  notice={{ phase, round: 1, previousAt: 1_800_000_000_000 }}
                />
              ) : (
                '检查会话刷新逻辑'
              )
            }
          />
        </div>
      </div>
      <SessionStaleNotice staleAt="14:20" />
      <div className="grid justify-items-start gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={critical}
          onClick={() => {
            const next = !critical
            setCritical(next)
            setPreview(memoryPreview(next))
          }}
        >
          {locale === 'zh' ? '严重告警' : 'Critical alert'}
        </Button>
      </div>
      {renderFailed ? (
        <PageError
          message="Example render failure"
          onRetry={() => setRenderFailed(false)}
        />
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => setRenderFailed(true)}
        >
          {locale === 'zh' ? '再次演示渲染错误' : 'Show the render error again'}
        </Button>
      )}
    </div>
  )
}
