// The status filter row of 会话 / 工单 (and the search under it), kept in
// view while the list scrolls. A phone sticks it to the page scroll below
// the safe area, edge to edge over the page gutter; a wide split sticks it
// to the top of the list column's own scroll. The list's own surface tone
// at 92 % with a blur, so a pushed-out section heading still shows through
// as it leaves (web-pwa.md, 2026-12-01; web-ux.md §1 background levels).
import { cn } from '#/lib/utils'

export function StickyBar({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      data-testid="sticky-bar"
      className={cn(
        'sticky top-[var(--safe-top)] z-20 -mx-[var(--page-x)] -my-1.5 grid gap-3 bg-brand-surface/92 px-[var(--page-x)] backdrop-blur py-1.5 md:top-0 md:mx-0 md:px-0',
        className,
      )}
    >
      {children}
    </div>
  )
}
