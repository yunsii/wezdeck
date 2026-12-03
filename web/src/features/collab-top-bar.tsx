// Top of 工单 (docs/web-ux.md §2): title (wide), the search, ghost icons
// (24 h metrics sheet, ticket activity) and the solid 新工单, one row on
// every width like 会话's.
import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import { ChartColumn, ListTree } from 'lucide-react'
import { useState } from 'react'

import { HeaderIconButton } from '#/components/deck/list-header'
import { Sheet } from '#/components/ui/sheet'
import { useLocale } from '#/lib/locale-context'
import { useIsWide } from '#/lib/use-media'
import { useMetricsSummary } from './collab-metrics'
import { NewTicketButton } from './ticket-new'

export function CollabTopBar({
  band,
  search,
}: {
  band: React.ReactNode
  /** the search field, on the title row (docs/web-ux.md §2) */
  search?: React.ReactNode
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const [open, setOpen] = useState(false)
  const wide = useIsWide()
  const summary = useMetricsSummary()
  // one row on every width, as 会话: title (wide), search, ghost icons, the
  // solid 新工单; the 24 h summary sits in the metrics icon's tooltip
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <h1 className="mr-1 hidden shrink-0 text-body font-semibold md:block">
        {t({ message: 'Tickets', context: 'nav' })}
      </h1>
      {search}
      <HeaderIconButton
        label={wide ? t`Runs, cache hit and cost` : t`Runs and cost`}
        title={
          wide
            ? `${t`Runs, cache hit and cost`} · ${summary}`
            : t`Runs and cost`
        }
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        data-testid="collab-metrics-button"
      >
        <ChartColumn size={18} aria-hidden />
      </HeaderIconButton>
      <Link
        to="/{-$locale}/console/activity"
        params={{ locale: locale === 'en' ? undefined : locale }}
        aria-label={t`Ticket activity`}
        title={wide ? `${t`Ticket activity`} (g a)` : t`Ticket activity`}
        className="inline-flex size-9 shrink-0 items-center justify-center rounded-control text-brand-muted outline-none transition-colors hover:bg-brand-soft hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand-running"
      >
        <ListTree size={18} aria-hidden />
      </Link>
      <NewTicketButton />
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={t`Runs, cache hit and cost`}
        className="md:max-w-5xl"
      >
        <div className="px-3 pb-3">{band}</div>
      </Sheet>
    </div>
  )
}
