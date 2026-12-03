// The console's section nav: the wide rail (RailLink) and the phone tab bar
// (TabLink). The page swaps at once on a section switch; only the selected
// block slides (ActiveIndicator, docs/web-motion.md).
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'

import { ActiveIndicator } from '#/lib/motion'
import { cn } from '#/lib/utils'
import { JUMP_KEYS } from './console-jump-keys'

export type Section =
  'diagnostics' | 'inbox' | 'collab' | 'sessions' | 'host' | 'activity' | 'me'

export const SECTION_PATH = {
  diagnostics: '/{-$locale}/console/diagnostics',
  inbox: '/{-$locale}/console/inbox',
  collab: '/{-$locale}/console/collab',
  sessions: '/{-$locale}/console/sessions',
  host: '/{-$locale}/console/host',
  activity: '/{-$locale}/console/activity',
  me: '/{-$locale}/console/me',
} as const

export type RailItem = {
  id: Section
  label: string
  icon: ReactNode
  local?: boolean
  footer?: boolean
}

export function RailLink({
  item,
  current,
  localeParam,
  badge,
  onSelect,
}: {
  item: RailItem
  current: Section
  localeParam: 'zh' | undefined
  badge?: number
  onSelect: (item: RailItem, active: boolean) => void
}) {
  const active =
    current === item.id ||
    (item.id === 'collab' && (current === 'activity' || current === 'inbox'))
  const jump = Object.entries(JUMP_KEYS).find(
    ([, section]) => section === item.id,
  )?.[0]
  return (
    <Link
      to={SECTION_PATH[item.id]}
      params={{ locale: localeParam }}
      aria-current={active ? 'page' : undefined}
      title={jump ? `${item.label} (g ${jump})` : item.label}
      onClick={(event) => {
        // a modified click still opens a new tab / window
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.button !== 0
        )
          return
        event.preventDefault()
        onSelect(item, active)
      }}
      className={cn(
        'relative flex min-h-13 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-card px-0.5 py-1.5 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
        active
          ? 'font-semibold text-status-running'
          : 'text-brand-muted hover:bg-brand-soft hover:text-brand-text',
      )}
    >
      {/* the selected block slides between sections; the page swaps at once */}
      {active ? (
        <ActiveIndicator
          layoutId="rail-active"
          className="absolute inset-0 rounded-card bg-brand-running/12"
        />
      ) : null}
      <span className="relative shrink-0">{item.icon}</span>
      <span className="relative max-w-full truncate text-meta leading-tight">
        {item.label}
      </span>
      {badge ? (
        <span className="absolute top-0.5 right-1">
          <CountBadge value={badge} />
        </span>
      ) : null}
    </Link>
  )
}

export function TabLink({
  item,
  active,
  badge,
  localeParam,
  onPress,
}: {
  item: RailItem
  active: boolean
  badge?: number
  localeParam: 'zh' | undefined
  onPress: () => void
}) {
  return (
    <Link
      to={SECTION_PATH[item.id]}
      params={{ locale: localeParam }}
      replace
      aria-current={active ? 'page' : undefined}
      onClick={(event) => {
        event.preventDefault()
        onPress()
      }}
      // no color transition: the page swaps at once (a section
      // switch is instant), so a 150 ms fade left the old tab lit
      // over the new page
      className={cn(
        'relative flex min-h-12 flex-col items-center justify-center gap-0.5 text-meta',
        active ? 'font-semibold text-status-running' : 'text-brand-label',
      )}
    >
      {/* the selected pill (Material 3 nav bar) slides between tabs */}
      <span className="relative flex h-7 w-14 items-center justify-center [&>svg]:relative [&>svg]:size-5.5">
        {active ? (
          <ActiveIndicator
            layoutId="tab-active"
            className="absolute inset-0 rounded-full bg-brand-running/12"
          />
        ) : null}
        {item.icon}
      </span>
      <span>{item.label}</span>
      {badge ? (
        <span className="absolute top-0.5 left-[calc(50%+6px)]">
          <CountBadge value={badge} />
        </span>
      ) : null}
    </Link>
  )
}

function CountBadge({ value }: { value: number }) {
  return (
    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-brand-waiting px-1.5 text-meta leading-5 font-semibold text-on-waiting">
      {value > 99 ? '99+' : value}
    </span>
  )
}
