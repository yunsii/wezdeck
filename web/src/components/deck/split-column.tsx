// The list column of a wide split (会话 / 工单 / 主机 / 我的 / 诊断): its
// title bar and tool bar (bar.tsx) hold still, and only the list under them
// scrolls. OverlayScrollbars paint over the content edge (no classic
// gutter), so hover-show never shifts card width; left/right use the same
// --split-pad.
import { useEffect, useRef } from 'react'

import { ListBar, barTone } from '#/components/deck/bar'
import { OverlayScroll } from '#/components/deck/overlay-scroll'
import { SectionStrip } from '#/components/deck/section-strip'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'

const USER_SCROLL_WINDOW_MS = 600

export function SplitColumn({
  label,
  bar,
  refreshing,
  head,
  headClassName,
  foot,
  overlay,
  className,
  children,
}: {
  label: string
  /** the title bar (bar.tsx ListBar): title, search, actions */
  bar: React.ReactNode
  /** the list shows its cached answer while it refreshes (RefreshLine) */
  refreshing?: boolean
  /** the tool bar under it (filter, notices); none = no tool bar */
  head?: React.ReactNode
  /** pinned under the scrolling list (会话's agent status strip) */
  foot?: React.ReactNode
  /** absolutely placed over the list scroller (会话's off-screen row bar) */
  overlay?: React.ReactNode
  headClassName?: string
  className?: string
  children: React.ReactNode
}) {
  const asideRef = useRef<HTMLElement>(null)
  const listBox = useRef<HTMLDivElement>(null)

  // Observe unexpected scrollTop jumps inside the split list (not driven by
  // recent wheel / touch / pointer input) so list flicker leaves a trace.
  useEffect(() => {
    const aside = asideRef.current
    if (!aside) return
    let lastUserInput = 0
    let lastTop = -1
    let lastHeight = -1
    let lastTraceAt = 0
    const markUser = () => {
      lastUserInput = performance.now()
    }
    const onScroll = (event: Event) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const top = Math.round(target.scrollTop)
      const height = target.scrollHeight
      const now = performance.now()
      const user = now - lastUserInput < USER_SCROLL_WINDOW_MS
      if (
        lastTop >= 0 &&
        !user &&
        Math.abs(top - lastTop) >= 4 &&
        now - lastTraceAt >= 200
      ) {
        lastTraceAt = now
        trace('split-list-scroll', {
          label,
          from: lastTop,
          to: top,
          height,
          prevHeight: lastHeight,
        })
      }
      lastTop = top
      lastHeight = height
    }
    aside.addEventListener('wheel', markUser, { passive: true, capture: true })
    aside.addEventListener('touchstart', markUser, {
      passive: true,
      capture: true,
    })
    aside.addEventListener('pointerdown', markUser, {
      passive: true,
      capture: true,
    })
    aside.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      aside.removeEventListener('wheel', markUser, { capture: true })
      aside.removeEventListener('touchstart', markUser, { capture: true })
      aside.removeEventListener('pointerdown', markUser, { capture: true })
      aside.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [label])

  return (
    <aside
      ref={asideRef}
      aria-label={label}
      className={cn(
        'vt-split-list flex h-full min-h-0 w-full flex-col contain-strict [--split-pad:var(--page-x)]',
        className,
      )}
    >
      <ListBar refreshing={refreshing} className="px-[var(--split-pad)]">
        {bar}
      </ListBar>
      {head ? (
        <div
          data-testid="split-head"
          className={cn(
            'grid shrink-0 gap-2 overflow-hidden px-[var(--split-pad)] py-2',
            barTone,
            headClassName,
          )}
        >
          {head}
        </div>
      ) : null}
      {/* overscroll contained: past its top or end the list used to chain
          the wheel into the page, scrolling the pane beside it */}
      <div ref={listBox} className="relative min-h-0 flex-1">
        <OverlayScroll className="overscroll-contain">
          <div
            data-testid="split-body"
            className="grid content-start gap-0 pt-0 pb-0"
          >
            {children}
          </div>
        </OverlayScroll>
        {/* the section the list is in, at its top (section-strip.tsx) */}
        <SectionStrip bar={listBox} scroller={listBox} className="top-0 z-20" />
        {overlay}
      </div>
      {foot ? (
        <div
          data-testid="split-foot"
          className="shrink-0 px-[var(--split-pad)] py-1.5 shadow-[inset_0_1px_0_var(--brand-edge)]"
        >
          {foot}
        </div>
      ) : null}
    </aside>
  )
}
