import { useLingui } from '@lingui/react/macro'
import { Link, useParams } from '@tanstack/react-router'
import { Activity, ChevronRight, Clock3, Monitor, Wrench } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '#/lib/utils'

import { SplitColumn } from '#/components/deck/split-column'
import { PageBar } from '#/components/deck/detail-header'
import { BarTitle, groupEdge } from '#/components/deck/bar'
import { StickyBar } from '#/components/deck/sticky-bar'
import { useGoBack } from '#/lib/go-back'
import { useLocale } from '#/lib/locale-context'
import { useIsWide, useIsWidePhoneFirst } from '#/lib/use-media'
import { useConsoleMode } from './console-mode'
import { HostPage } from './host-details'
import type { HostPageKind } from './host-details'
import { SchedulePage } from './host-schedule'

export const HOST_PAGES = [
  'resources',
  'controls',
  'schedule',
  'status',
] as const
type HostSection = HostPageKind | 'schedule'

function useHostEntries(): Array<{
  page: HostSection
  title: string
  icon: LucideIcon
}> {
  const { t } = useLingui()
  const local = useConsoleMode() === 'local'
  return [
    { page: 'resources', title: t`Host resources`, icon: Activity },
    { page: 'controls', title: t`Quick controls`, icon: Wrench },
    { page: 'schedule', title: t`Scheduled tasks`, icon: Clock3 },
    ...(local
      ? [{ page: 'status' as const, title: t`Host status`, icon: Monitor }]
      : []),
  ]
}

function HostIndex({ active }: { active?: HostSection }) {
  const { locale } = useLocale()
  const wide = useIsWide()
  const entries = useHostEntries()
  return (
    <ul className={cn('me-list', groupEdge)}>
      {entries.map(({ page, title, icon: Icon }) => (
        <li key={page}>
          <Link
            to="/{-$locale}/console/host/$page"
            params={{ locale: locale === 'en' ? undefined : locale, page }}
            replace={wide}
            aria-current={active === page ? 'page' : undefined}
            data-host-page={page}
            data-selected={active === page ? '' : undefined}
            className="list-row flex min-h-13 items-center gap-3 px-4 py-2.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-brand-running focus-visible:ring-inset md:px-3"
          >
            <Icon size={18} aria-hidden className="shrink-0 text-brand-label" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <ChevronRight
              size={18}
              aria-hidden
              className="shrink-0 text-brand-label"
            />
          </Link>
        </li>
      ))}
    </ul>
  )
}

function HostDetail({ page }: { page: HostSection }) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const leave = useGoBack({
    to: '/{-$locale}/console/host',
    params: { locale: locale === 'en' ? undefined : locale },
  })
  const titles: Record<HostSection, string> = {
    resources: t`Host resources`,
    controls: t`Quick controls`,
    schedule: t`Scheduled tasks`,
    status: t`Host status`,
  }
  return (
    <div
      data-testid="host-detail"
      data-host-detail={page}
      className="grid w-full min-w-0 content-start gap-3 pb-6 [--sticky-top:calc(3.5rem-1px)] [&_.section-heading]:bg-brand-deck [&_.section-heading>button]:px-0"
    >
      <PageBar title={titles[page]} back={{ label: t`Back`, onClick: leave }} />
      {/* the bar spans the pane; the body keeps its reading width */}
      <div className="mx-auto grid w-full max-w-5xl min-w-0 content-start gap-3">
        {page === 'schedule' ? <SchedulePage /> : <HostPage page={page} />}
      </div>
    </div>
  )
}

export function ConsoleHostPage() {
  const { t } = useLingui()
  const { page } = useParams({ strict: false })
  const known = HOST_PAGES.find((name) => name === page)
  const wide = useIsWidePhoneFirst()
  if (wide)
    return (
      <div
        data-testid="host-page"
        className="grid h-[100cqh] grid-cols-[minmax(260px,320px)_minmax(0,1fr)] items-stretch overflow-hidden"
      >
        <SplitColumn
          label={t`Host`}
          className="bg-brand-deck [--split-pad:0.75rem]"
          bar={<BarTitle>{t`Host`}</BarTitle>}
        >
          <HostIndex active={known ?? 'resources'} />
        </SplitColumn>
        <div
          data-testid="host-pane"
          className="vt-split-pane h-full min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain border-l border-brand-edge px-[var(--page-x)] pb-5 md:px-6"
        >
          <HostDetail page={known ?? 'resources'} />
        </div>
      </div>
    )
  if (known) return <HostDetail page={known} />
  return (
    <div
      data-testid="host-page"
      className="flex min-h-full w-full flex-1 flex-col bg-brand-deck"
    >
      <StickyBar
        // opaque: no section headings slide under it here (web-ux.md §1)
        className="bg-brand-surface"
        bar={<BarTitle>{t`Host`}</BarTitle>}
      />
      <HostIndex />
    </div>
  )
}
