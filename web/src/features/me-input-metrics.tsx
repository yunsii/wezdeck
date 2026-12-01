import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { z } from '#/lib/zod'

import { SectionHeading } from '#/components/ui/section-heading'
import { useLocale } from '#/lib/locale-context'
import { hostRead } from '#/lib/runtime-client'

const counts = z.object({
  direct_chars: z.number(),
  pasted_chars: z.number(),
  composition_chars: z.number(),
  other_chars: z.number(),
  pasted_images: z.number(),
  selected_images: z.number(),
  submissions: z.number(),
})
const summarySchema = z.object({
  available: z.literal(true),
  mobile: counts,
  desktop: counts,
  totals: counts,
  devices: z.array(
    z.object({ id: z.string(), form_factor: z.string(), counts }),
  ),
})

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 border-b border-brand-edge py-3">
      <div className="text-caption text-brand-muted">{label}</div>
      <div className="mt-1 text-title font-semibold tabular-nums text-brand-text">
        {value}
      </div>
    </div>
  )
}

export function WebInputMetrics({
  period,
  enabled,
}: {
  period: 'this' | 'last' | '14d'
  enabled: boolean
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const number = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')
  const query = useQuery({
    queryKey: ['web-input-metrics', period],
    queryFn: async () =>
      summarySchema.parse(await hostRead('input.metrics', { period })),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  })
  if (!enabled) return null
  const totals = query.data?.totals
  const direct = (totals?.direct_chars ?? 0) + (totals?.composition_chars ?? 0)
  const pasted = totals?.pasted_chars ?? 0
  const share =
    direct + pasted ? Math.round((direct / (direct + pasted)) * 100) : 0
  const devices = query.data?.devices ?? []
  return (
    <section className="grid gap-3" data-testid="web-input-metrics">
      <SectionHeading>{t`Web input`}</SectionHeading>
      {query.isPending ? (
        <p
          role="status"
          className="text-caption text-brand-muted"
        >{t`Loading input activity…`}</p>
      ) : query.isError ? (
        <p
          role="alert"
          className="text-caption text-status-waiting"
        >{t`Input activity is unavailable.`}</p>
      ) : !query.data.totals.submissions ? (
        <p className="text-caption text-brand-muted">{t`No submitted input activity in this period.`}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-x-5 md:grid-cols-4">
            <Figure label={t`Web direct input`} value={number.format(direct)} />
            <Figure label={t`Web pasted text`} value={number.format(pasted)} />
            <Figure
              label={t`Web pasted images`}
              value={number.format(query.data.totals.pasted_images)}
            />
            <Figure
              label={t`Web selected images`}
              value={number.format(query.data.totals.selected_images)}
            />
            <Figure
              label={t`Web other input`}
              value={number.format(query.data.totals.other_chars)}
            />
            <Figure label={t`Direct input share`} value={`${share}%`} />
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-caption text-brand-muted">
            <span>
              {t`Mobile`} · {number.format(query.data.mobile.submissions)}
            </span>
            <span>
              {t`Desktop`} · {number.format(query.data.desktop.submissions)}
            </span>
          </div>
          {devices.length ? (
            <div className="grid gap-1 border-t border-brand-edge pt-3">
              <div className="grid grid-cols-[minmax(0,1fr)_4rem_4rem_3rem] gap-2 text-meta text-brand-label">
                <span>{t`Device`}</span>
                <span className="text-right">{t`Direct`}</span>
                <span className="text-right">{t`Paste`}</span>
                <span className="text-right">{t`Images`}</span>
              </div>
              {devices.map((device) => (
                <div
                  key={`${device.id}:${device.form_factor}`}
                  className="grid grid-cols-[minmax(0,1fr)_4rem_4rem_3rem] gap-2 py-1 text-caption text-brand-text"
                >
                  <span className="grid min-w-0" title={device.id}>
                    <span className="truncate">
                      {device.id === 'local'
                        ? t`This computer`
                        : `…${device.id.slice(-8)}`}
                    </span>
                    <span className="text-meta text-brand-muted">
                      {device.form_factor === 'mobile' ? t`Mobile` : t`Desktop`}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    {number.format(
                      device.counts.direct_chars +
                        device.counts.composition_chars,
                    )}
                  </span>
                  <span className="text-right tabular-nums">
                    {number.format(device.counts.pasted_chars)}
                  </span>
                  <span className="text-right tabular-nums">
                    {number.format(device.counts.pasted_images)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
