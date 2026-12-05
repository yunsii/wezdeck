// The section a scroller is in, pinned at its top edge (docs/web-pwa.md
// "Sticky context"; Telegram's floating date) — the one way section titles
// stick. Titles stay in the flow and register what they look like and hold
// (`useSectionTitle`); once one has scrolled past the edge this strip shows
// that registered title in its place, interactive as the title itself (会话's
// repository title opens its links, its menu on a long press), and the next
// title crossing the edge rolls in. The strip hangs from the bar above the
// scroller and moves with it (the bar's sticky layer, or a bar that does not
// scroll), so a fast fling cannot open a seam — a title stuck on its own
// drifted from the bar for a frame and showed the rows between, and between
// two titles nothing was pinned at all (2026-12-04).
//
// Hosts: PageBar (主机 / 我的 subpages), StickyBar (phone list pages: 会话,
// 工单动态), Sheet (its header over its body), SplitColumn (a wide list
// column). A scroller without one keeps the title's own sticky.
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { RefObject } from 'react'

import { OVERLAY_SCROLL_READY } from '#/components/deck/overlay-scroll'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'

export type SectionTitle = {
  /** the title's look: fill, padding, type (no position) */
  className: string
  /** what it holds; `pinned` in the strip (drop test ids there), where
   *  `jump` brings the title's section to the top */
  content: (pinned: boolean, jump: () => void) => React.ReactNode
  /** holds its own controls; else the strip is a button to its section */
  interactive?: boolean
}

const titles = new WeakMap<Element, { current: SectionTitle }>()

/**
 * Register a section title for the strip: spread the result on the title's
 * element (it carries `data-section-title`, the strip's mark).
 */
export function useSectionTitle(title: SectionTitle) {
  const latest = useRef(title)
  latest.current = title
  const ref = useCallback((el: HTMLElement | null) => {
    if (el) titles.set(el, latest)
  }, [])
  return { ref, 'data-section-title': '' }
}

/** the nearest ancestor that scrolls — an OverlayScrollbars viewport
 *  even while its content fits: it sets `overflow: hidden` then, and its
 *  titles read as the page's (2026-12-04: the strip went empty after
 *  进行中, a short list, and stayed empty back on 全部) */
export function scrollerOf(el: HTMLElement) {
  for (let node = el.parentElement; node; node = node.parentElement)
    if (
      node.hasAttribute('data-overlayscrollbars-viewport') ||
      /auto|scroll/.test(getComputedStyle(node).overflowY)
    )
      return node
  return null
}

/** where each strip's scroller pins: its root → the edge's viewport top */
const edges = new Map<Element, () => number>()

/**
 * A title's section (the title's parent) to where titles pin: the strip's
 * edge, under the bar, when a strip holds the title's scroller — the
 * scroller's top would put it under the bar — else the scroller's top.
 * Traced as `section-jump` — scroller position and the section's offset
 * before and after — because it worked headless yet not on a phone
 * (2026-11-23): the next `wezdeck-host diag` shows what happened.
 */
export function jumpToSection(heading: HTMLElement) {
  const section = heading.parentElement
  const box =
    scrollerOf(heading) ?? (document.scrollingElement as HTMLElement | null)
  if (!section || !box) return
  let host: Element | null = null
  for (const root of edges.keys())
    if (root.contains(heading) && (!host || host.contains(root))) host = root
  const edge =
    (host && edges.get(host)) ||
    (() =>
      box === document.scrollingElement ? 0 : box.getBoundingClientRect().top)
  const offset = () => Math.round(section.getBoundingClientRect().top - edge())
  const before = { scrollTop: Math.round(box.scrollTop), offset: offset() }
  box.scrollBy({ top: offset(), behavior: 'smooth' })
  setTimeout(() => {
    trace('section-jump', {
      heading: heading.textContent.trim().slice(0, 30),
      scroller: `${box.tagName.toLowerCase()}${box.id ? `#${box.id}` : ''}`,
      before,
      after: { scrollTop: Math.round(box.scrollTop), offset: offset() },
    })
  }, 700)
}

/**
 * How far the title's ancestors up to `root` are shifted sideways (a view
 * pager's sliding track, view-swipe.tsx): measured mid-swipe, the gutters
 * went a screen off and the title's right-hand icon sat at the left
 * (2026-12-04). The gutters are the title's place at rest.
 */
function slidX(el: HTMLElement, root: Element) {
  let dx = 0
  for (let node = el.parentElement; node && node !== root;) {
    const style = getComputedStyle(node)
    if (style.transform !== 'none')
      dx += new DOMMatrixReadOnly(style.transform).m41
    if (style.translate !== 'none') dx += parseFloat(style.translate) || 0
    node = node.parentElement
  }
  return dx
}

type Shown = {
  key: number
  dir: 'down' | 'up'
  title: { current: SectionTitle }
  heading: HTMLElement
  /** the title's box against the strip's: its gutters */
  left: number
  right: number
  fill: string
}

export function SectionStrip({
  bar,
  scroller: within,
  className,
}: {
  /** the bar the strip hangs from (positioned) */
  bar: RefObject<HTMLElement | null>
  /** the element holding the scroller, when the bar is outside it (a
   *  sheet's body, a split column's list); by default the bar's own
   *  scroller (a sticky bar) */
  scroller?: RefObject<HTMLElement | null>
  /** where the strip hangs in the bar: `top-full` by default */
  className?: string
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState<Shown | null>(null)
  const [leaving, setLeaving] = useState<Shown | null>(null)
  const showing = useRef<Shown | null>(null)

  useEffect(() => {
    const host = bar.current
    const edgeEl = anchor.current
    const root = within?.current ?? (host && scrollerOf(host))
    if (!host || !edgeEl || !root) return
    let frame = 0
    let key = 0
    let lastTop = 0
    // what woke this frame: only a scroll past a title rolls
    let scrolled = false
    const titlesOf = (edge: number) =>
      [...root.querySelectorAll<HTMLElement>('[data-section-title]')].filter(
        (title) => {
          // a pager's neighbouring view (inert while it peeks in), or a
          // demo's sample list (交互调试): not the page's sections
          if (title.closest('[inert], [data-no-section-strip]')) return false
          const scroller = scrollerOf(title)
          if (!scroller) return false
          // the scroller right under the bar, not a nested column's
          if (!within) return scroller === root
          return (
            root.contains(scroller) &&
            Math.abs(scroller.getBoundingClientRect().top - edge) < 2
          )
        },
      )
    const update = () => {
      frame = 0
      const box = edgeEl.getBoundingClientRect()
      const edge = box.top
      const list = titlesOf(edge)
      const scroller = list.length ? scrollerOf(list[0]) : null
      const top = scroller?.scrollTop ?? 0
      // at the edge counts once scrolled: a jump lands a title exactly
      // there, and the title before it must not stay over it; at rest on
      // top the title is in view itself (2026-12-04)
      const reach = top > 0 ? edge + 0.5 : edge - 0.5
      let pick: HTMLElement | null = null
      for (const title of list) {
        // in the flow here: this strip pins it instead
        title.dataset.strip = ''
        if (title.getBoundingClientRect().top < reach) pick = title
      }
      const dir: Shown['dir'] = top >= lastTop ? 'down' : 'up'
      lastTop = top
      const from = showing.current
      if (pick === (from?.heading ?? null)) return
      const title = pick ? titles.get(pick) : undefined
      let next: Shown | null = null
      if (pick && title) {
        const rect = pick.getBoundingClientRect()
        const dx = slidX(pick, root)
        next = {
          key: ++key,
          dir,
          title,
          heading: pick,
          left: Math.round(rect.left - dx - box.left),
          right: Math.round(box.right - (rect.right - dx)),
          fill: getComputedStyle(pick).backgroundColor,
        }
      }
      // appearing and leaving happen where the title itself is: at once;
      // one title giving way to the next rolls — when a scroll carried it
      // past, not when the list was swapped under the strip (another
      // session filter regroups it: its old title is gone from the page,
      // and the first title rolled in on every switch, 2026-12-04)
      const roll = Boolean(next && from && scrolled && from.heading.isConnected)
      scrolled = false
      trace('section-strip', {
        from: from?.heading.textContent.trim().slice(0, 30) ?? null,
        to: pick?.textContent.trim().slice(0, 30) ?? null,
        dir,
        roll,
      })
      showing.current = next
      // committed in this frame: left to React's scheduler the strip
      // painted a frame after the list it names (2026-12-04)
      flushSync(() => {
        setLeaving(roll && from ? { ...from, dir } : null)
        setShown(next)
      })
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const onScroll = () => {
      scrolled = true
      schedule()
    }
    const edgeTop = () => edgeEl.getBoundingClientRect().top
    edges.set(root, edgeTop)
    update()
    // capture: the scroller may sit below `root` and be swapped
    // (OverlayScrollbars initializing a split column)
    root.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    // a remounted list (another session view) gets its scroller a beat
    // later, with no node added: until then its titles were not this
    // strip's and it stayed empty (2026-12-04)
    root.addEventListener(OVERLAY_SCROLL_READY, schedule)
    // new titles: a page swapped into the same scroller, a list regrouped
    const observer = new MutationObserver(schedule)
    observer.observe(root, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      root.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', schedule)
      root.removeEventListener(OVERLAY_SCROLL_READY, schedule)
      observer.disconnect()
      if (edges.get(root) === edgeTop) edges.delete(root)
      showing.current = null
    }
  }, [bar, within])

  const jump = jumpToSection
  const face = (item: Shown, role: 'in' | 'out' | 'still') => (
    <div
      // one key through in → still → out: a remount would close its menu
      key={item.key}
      aria-hidden={role === 'out' || undefined}
      data-dir={item.dir}
      data-testid={role === 'out' ? undefined : 'section-strip-title'}
      onAnimationEnd={role === 'out' ? () => setLeaving(null) : undefined}
      className={cn(
        role === 'out' &&
          'section-strip-out pointer-events-none absolute inset-x-0 top-0',
        role === 'in' && 'section-strip-in',
      )}
      style={{ marginLeft: item.left, marginRight: item.right }}
    >
      {/* margins off: a title's bleed is in the measured gutters */}
      <div className={item.title.current.className} style={{ margin: 0 }}>
        {item.title.current.content(true, () => jump(item.heading))}
      </div>
    </div>
  )
  return (
    <div
      ref={anchor}
      className={cn(
        'pointer-events-none absolute inset-x-0 top-full h-0',
        className,
      )}
    >
      {shown ? (
        <div
          data-testid="section-strip"
          className="pointer-events-auto relative z-10 overflow-hidden"
          style={{ background: shown.fill }}
        >
          {leaving ? face(leaving, 'out') : null}
          {shown.title.current.interactive ? (
            face(shown, leaving ? 'in' : 'still')
          ) : (
            <button
              type="button"
              onClick={() => jump(shown.heading)}
              className="block w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running focus-visible:ring-inset"
            >
              {face(shown, leaving ? 'in' : 'still')}
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}
