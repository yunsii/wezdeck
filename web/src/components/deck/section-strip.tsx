// The section a scroller is in, pinned under the bar above it (docs/web-pwa.md
// "Sticky context"; Telegram's floating date) — the one way section headings
// stick. The scroller's SectionHeadings stay in the flow; once one has
// scrolled under the bar this strip, hung from the bar's bottom edge, shows
// its title in the heading's own place and look, and the next one crossing
// the edge rolls its title in. It moves with the bar (part of its sticky
// layer, or the bar does not scroll at all), so a fast fling cannot open a
// seam between them — a heading stuck on its own drifted from the bar for a
// frame and showed the rows between, and between two headings nothing was
// pinned at all (2026-12-04).
//
// Hosts: PageBar (主机 / 我的 subpages), StickyBar (phone list pages), Sheet
// (its header over its body). A scroller without one keeps the heading's
// own sticky (section-heading.tsx).
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { scrollerOf } from '#/components/ui/section-heading'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'

type Look = {
  text: string
  height: number
  pad: number
  color: string
  fill: string
  font: string
}

type Shown = Look & { key: number; dir: 'down' | 'up' }

/** the SectionHeadings of `scroller` itself, not of a nested scroller (会话's
 *  repository headings share the class, not the mark: they stay sticky) */
function headingsOf(scroller: HTMLElement) {
  return [
    ...scroller.querySelectorAll<HTMLElement>('[data-section-title]'),
  ].filter((heading) => scrollerOf(heading) === scroller)
}

function lookOf(heading: HTMLElement, left: number): Look {
  const style = getComputedStyle(heading)
  const button = heading.querySelector<HTMLElement>('[data-section-heading]')
  const inner = button ?? heading
  const padStart = parseFloat(getComputedStyle(inner).paddingLeft) || 0
  return {
    text: heading.textContent.trim(),
    height: Math.round(heading.getBoundingClientRect().height),
    pad: Math.round(inner.getBoundingClientRect().left + padStart - left),
    color: style.color,
    fill: style.backgroundColor,
    font: style.font,
  }
}

export function SectionStrip({
  bar,
  scroller: body,
  className,
}: {
  /** the element whose bottom edge the strip hangs from; positioned */
  bar: RefObject<HTMLElement | null>
  /** the scroller below the bar, when the bar is outside it (a sheet's
   *  header); by default the bar's own scroller (a sticky bar) */
  scroller?: RefObject<HTMLElement | null>
  /** where it hangs: `top-full` by default */
  className?: string
}) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [leaving, setLeaving] = useState<Shown | null>(null)
  const current = useRef<HTMLElement | null>(null)
  const showing = useRef<Shown | null>(null)

  useEffect(() => {
    const header = bar.current
    const scroller = body?.current ?? (header && scrollerOf(header))
    if (!header || !scroller) return
    let frame = 0
    let key = 0
    let lastTop = scroller.scrollTop
    const update = () => {
      frame = 0
      const edge = header.getBoundingClientRect().bottom
      const list = headingsOf(scroller)
      let pick: HTMLElement | null = null
      for (const heading of list) {
        // in the flow here: this strip pins it instead
        heading.dataset.strip = ''
        if (heading.getBoundingClientRect().top < edge - 0.5) pick = heading
      }
      const dir: Shown['dir'] = scroller.scrollTop >= lastTop ? 'down' : 'up'
      lastTop = scroller.scrollTop
      if (pick === current.current) return
      const from = current.current
      current.current = pick
      trace('section-strip', {
        from: from?.textContent.trim().slice(0, 30) ?? null,
        to: pick?.textContent.trim().slice(0, 30) ?? null,
        dir,
      })
      const next = pick
        ? {
            ...lookOf(pick, header.getBoundingClientRect().left),
            key: ++key,
            dir,
          }
        : null
      // appearing and leaving happen where the heading itself is: at once;
      // one title giving way to the next slides
      const previous = showing.current
      setLeaving(next && from && previous ? { ...previous, dir } : null)
      showing.current = next
      setShown(next)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    scroller.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    // a page swapped in the same scroller (a wide pane) brings new headings
    const observer = new MutationObserver(schedule)
    observer.observe(scroller, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
      current.current = null
      showing.current = null
    }
  }, [bar, body])

  if (!shown) return null
  const jump = () => {
    const heading = current.current
    const header = bar.current
    const scroller = body?.current ?? (header && scrollerOf(header))
    const section = heading?.parentElement
    if (!section || !header || !scroller) return
    scroller.scrollBy({
      top:
        section.getBoundingClientRect().top -
        header.getBoundingClientRect().bottom,
      behavior: 'smooth',
    })
  }
  return (
    <button
      type="button"
      data-testid="section-strip"
      onClick={jump}
      style={{ height: shown.height, background: shown.fill }}
      className={cn(
        'absolute inset-x-0 top-full z-10 block cursor-pointer overflow-hidden text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running focus-visible:ring-inset',
        className,
      )}
    >
      {leaving ? (
        <span
          key={`out-${leaving.key}`}
          aria-hidden
          data-dir={leaving.dir}
          onAnimationEnd={() => setLeaving(null)}
          className="section-strip-out absolute inset-0 flex items-center truncate"
          style={{
            paddingLeft: leaving.pad,
            color: leaving.color,
            font: leaving.font,
          }}
        >
          {leaving.text}
        </span>
      ) : null}
      <span
        key={shown.key}
        data-dir={shown.dir}
        data-testid="section-strip-title"
        className={
          leaving
            ? 'section-strip-in absolute inset-0 flex items-center truncate'
            : 'absolute inset-0 flex items-center truncate'
        }
        style={{ paddingLeft: shown.pad, color: shown.color, font: shown.font }}
      >
        {shown.text}
      </span>
    </button>
  )
}
