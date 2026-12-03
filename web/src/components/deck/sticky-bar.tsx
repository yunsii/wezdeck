// A phone list page's head (and a wide page's before the split mounts),
// kept in view while the list scrolls: the title bar, then the tool bar
// (bar.tsx) — the same two bars as a wide list column (SplitColumn). Kept
// at 92 % with a blur, so a pushed-out section heading still shows through
// as it leaves (web-pwa.md, 2026-12-01; web-ux.md §1 background levels).
import { cn } from '#/lib/utils'

import { ListBar, ToolBar } from './bar'

export function StickyBar({
  bar,
  barRef,
  refreshing,
  className,
  children,
}: {
  /** the title bar's content */
  bar: React.ReactNode
  barRef?: React.Ref<HTMLDivElement>
  refreshing?: boolean
  className?: string
  /** the tool bar's content (search, filter); none = no tool bar */
  children?: React.ReactNode
}) {
  return (
    <div
      data-testid="sticky-bar"
      className={cn(
        'sticky top-0 z-20 grid bg-brand-surface/92 pt-[var(--safe-top)] backdrop-blur',
        className,
      )}
    >
      <ListBar ref={barRef} refreshing={refreshing} className="bg-transparent">
        {bar}
      </ListBar>
      {children ? (
        <ToolBar className="bg-transparent">{children}</ToolBar>
      ) : null}
    </div>
  )
}
