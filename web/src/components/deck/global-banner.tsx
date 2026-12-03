// The global banner: one full-width, square strip at the very top of the
// app, above every page and both navigations (Discord's notice bar,
// Telegram's "Connecting…"). It is a row of the shell's grid, so it never
// covers the composer, the tab bar or a header's buttons — the floating
// version over the bottom dock did (2026-12-01).
//
// It slides in: the row's height opens from the notch (which the page gives
// up to it in the same frame) to its own over medium, enter curve, the text
// sliding down from under its top edge; it closes the same way over exit,
// keeping its last text, and leaves in the frame the page takes the notch
// back. No opacity anywhere (docs/web-motion.md). Under reduced motion it
// swaps at once.
//
// Taking a row moves the page scroller's top edge. What the reader is
// looking at stays put, every frame: before the DOM changes the strip
// snapshots the element at the middle of the scroller, and each frame
// (before paint) scrolls by however far that element moved — banner height
// and the page's own notch padding (--safe-top drops to 0, tokens.css) both
// included. At the top of a page nothing is held: the page moves down
// under the banner as a page would. A pinned chat re-pins itself
// (chat-scroll.ts follows a resized scroller).
//
// It owns the root's data-global-banner and --global-banner-h, which the
// top insets read (tokens.css); `banner` client-trace rows record each
// show / hide with the hold it applied (docs/web-pwa.md).
import { animate } from 'motion/react'
import { Component } from 'react'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'

import { trace } from '#/lib/client-trace'
import { DURATION, EASE } from '#/lib/motion'

type Props = {
  /** whether the strip holds anything; false collapses the row to 0 */
  show: boolean
  /** a stable name for the trace (resource, connection…) */
  name: string
  /** told right before the strip moves the page, so a scroll watcher
   *  (chat-jump-trace markOwnScroll) does not count it as the reader's */
  onOwnScroll?: (page: HTMLElement) => void
  children?: ReactNode
}

type State = { shown: boolean; leaving: boolean }

type Anchor = { page: HTMLElement; node: Element; top: number } | null

function pageScroller(slot: HTMLElement | null) {
  return (
    slot
      ?.closest('[data-deck]')
      ?.querySelector<HTMLElement>('[data-scroll-owner]') ?? null
  )
}

/** the element the reader is looking at: the middle of the scroller */
function readAnchor(page: HTMLElement | null): Anchor {
  if (!page || page.scrollTop <= 0) return null
  const box = page.getBoundingClientRect()
  const node = document.elementFromPoint(
    box.left + box.width / 2,
    box.top + box.height / 2,
  )
  if (!node || !page.contains(node)) return null
  return { page, node, top: node.getBoundingClientRect().top }
}

/** px of the notch: what the page gives up to the strip as it shows */
function notchHeight() {
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:fixed;visibility:hidden;height:env(safe-area-inset-top,0px)'
  document.body.append(probe)
  const height = probe.offsetHeight
  probe.remove()
  return height
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export class GlobalBanner extends Component<Props, State> {
  state: State = { shown: this.props.show, leaving: false }
  private slot: HTMLDivElement | null = null
  private inner: HTMLDivElement | null = null
  private observer: ResizeObserver | null = null
  /** the text a closing strip keeps until it is gone */
  private kept: ReactNode = null
  private slide: { stop: () => void } | null = null
  /** the strip's height this frame while it slides */
  private height = 0

  static getDerivedStateFromProps(props: Props, state: State) {
    if (props.show === state.shown) return null
    // under reduced motion the strip empties at once, as it always did
    return { shown: props.show, leaving: !props.show && !still() }
  }

  /** the root's attribute and --global-banner-h; `height` while sliding */
  private publish(
    height = this.props.show ? (this.slot?.offsetHeight ?? 0) : 0,
  ) {
    const root = document.documentElement
    if (height > 0) {
      root.dataset.globalBanner = this.props.name
      root.style.setProperty('--global-banner-h', `${height}px`)
    } else {
      delete root.dataset.globalBanner
      root.style.removeProperty('--global-banner-h')
    }
    return height
  }

  /** scroll the reader's element back to where it was; px moved */
  private hold(anchor: Anchor) {
    if (!anchor?.node.isConnected) return 0
    const moved = anchor.node.getBoundingClientRect().top - anchor.top
    if (Math.abs(moved) < 0.5) return 0
    this.props.onOwnScroll?.(anchor.page)
    anchor.page.scrollTop += moved
    return moved
  }

  private record(from: number, to: number, anchor: Anchor, held: number) {
    trace('banner', {
      name: this.props.name,
      from,
      to,
      held: anchor ? Math.round(held) : null,
    })
  }

  /** the strip at `height` px this frame, its text slid to match */
  private frame(height: number, full: number) {
    this.height = height
    if (this.slot) {
      this.slot.style.height = `${height}px`
      this.slot.style.overflow = 'hidden'
      this.slot.dataset.sliding = ''
    }
    if (this.inner)
      this.inner.style.transform = `translateY(${Math.min(0, height - full)}px)`
    this.publish(height)
  }

  private rest() {
    this.slide = null
    if (this.slot) {
      this.slot.style.height = ''
      this.slot.style.overflow = ''
      delete this.slot.dataset.sliding
    }
    if (this.inner) this.inner.style.transform = ''
  }

  private slideTo(show: boolean, anchor: Anchor, before: number) {
    const from = this.slide ? this.height : before
    this.slide?.stop()
    this.slide = null
    const full = this.inner?.offsetHeight ?? 0
    const notch = Math.min(notchHeight(), full)
    if (still() || !full) {
      // at once: publish first, the insets the layout reads change with it
      this.rest()
      const to = this.publish()
      this.record(from, to, anchor, this.hold(anchor))
      return
    }
    // the page gives the notch up (or takes it back) in the frame the strip
    // stands at the notch, so nothing moves at the swap
    const start = show ? Math.max(from, notch) : from
    const end = show ? full : notch
    let held = 0
    this.frame(start, full)
    held += this.hold(anchor)
    this.slide = animate(start, end, {
      duration: show ? DURATION.medium : DURATION.exit,
      ease: show ? EASE.enter : EASE.exit,
      onUpdate: (height) => {
        this.frame(height, full)
        held += this.hold(anchor)
      },
      onComplete: () => {
        if (!show) flushSync(() => this.setState({ leaving: false }))
        this.rest()
        held += this.hold(anchor)
        this.record(from, this.publish(), anchor, held)
      },
    })
  }

  componentDidMount() {
    if (this.props.show) {
      this.kept = this.props.children
      this.record(0, this.publish(), null, 0)
    }
    if (typeof ResizeObserver === 'undefined' || !this.slot) return
    // a wrap on rotate or a second alert: keep --global-banner-h current
    // (a slide publishes each frame itself)
    this.observer = new ResizeObserver(() => {
      if (!this.slide) this.publish()
    })
    this.observer.observe(this.slot)
  }

  getSnapshotBeforeUpdate(prev: Props) {
    if (prev.show === this.props.show) return null
    return {
      anchor: readAnchor(pageScroller(this.slot)),
      from: this.slot?.offsetHeight ?? 0,
    }
  }

  componentDidUpdate(
    _prev: Props,
    _state: State,
    snapshot: { anchor: Anchor; from: number } | null,
  ) {
    if (this.props.show) this.kept = this.props.children
    if (snapshot) this.slideTo(this.props.show, snapshot.anchor, snapshot.from)
    else if (!this.slide) this.publish()
  }

  componentWillUnmount() {
    this.slide?.stop()
    this.observer?.disconnect()
    delete document.documentElement.dataset.globalBanner
    document.documentElement.style.removeProperty('--global-banner-h')
  }

  render() {
    const content = this.props.show
      ? this.props.children
      : this.state.leaving
        ? this.kept
        : null
    return (
      <div
        ref={(node) => {
          this.slot = node
        }}
        data-testid="global-banner"
        data-show={this.props.show || undefined}
        className="global-banner min-w-0"
      >
        <div
          ref={(node) => {
            this.inner = node
          }}
        >
          {content}
        </div>
      </div>
    )
  }
}
