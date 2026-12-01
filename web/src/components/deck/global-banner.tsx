// The global banner: one full-width, square strip at the very top of the
// app, above every page and both navigations (Discord's notice bar,
// Telegram's "Connecting…"). It is a row of the shell's grid, so it never
// covers the composer, the tab bar or a header's buttons — the floating
// version over the bottom dock did (2026-12-01).
//
// Taking a row moves the page scroller's top edge. What the reader is
// looking at stays put: before the DOM changes the strip snapshots the
// element at the middle of the scroller, and after it changes (before
// paint) scrolls by however far that element moved — banner height and
// the page's own notch padding (--safe-top drops to 0, tokens.css) both
// included. At the top of a page nothing is held: the page moves down
// under the banner as a page would. A pinned chat re-pins itself
// (chat-scroll.ts follows a resized scroller).
//
// It owns the root's data-global-banner and --global-banner-h, which the
// top insets read (tokens.css); `banner` client-trace rows record each
// show / hide with the hold it applied (docs/web-pwa.md).
import { Component } from 'react'
import type { ReactNode } from 'react'

import { trace } from '#/lib/client-trace'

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

export class GlobalBanner extends Component<Props> {
  private slot: HTMLDivElement | null = null
  private observer: ResizeObserver | null = null

  private publish() {
    const root = document.documentElement
    const height = this.props.show ? (this.slot?.offsetHeight ?? 0) : 0
    if (height > 0) {
      root.dataset.globalBanner = this.props.name
      root.style.setProperty('--global-banner-h', `${height}px`)
    } else {
      delete root.dataset.globalBanner
      root.style.removeProperty('--global-banner-h')
    }
    return height
  }

  private hold(anchor: Anchor, from: number) {
    // publish first: the insets the layout reads change with the attribute
    const height = this.publish()
    let moved = 0
    if (anchor?.node.isConnected) {
      moved = anchor.node.getBoundingClientRect().top - anchor.top
      if (Math.abs(moved) >= 0.5) {
        this.props.onOwnScroll?.(anchor.page)
        anchor.page.scrollTop += moved
      }
    }
    trace('banner', {
      name: this.props.name,
      from,
      to: height,
      held: anchor ? Math.round(moved) : null,
    })
  }

  componentDidMount() {
    if (this.props.show) this.hold(null, 0)
    if (typeof ResizeObserver === 'undefined' || !this.slot) return
    // a wrap on rotate or a second alert: keep --global-banner-h current
    this.observer = new ResizeObserver(() => this.publish())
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
    _state: unknown,
    snapshot: { anchor: Anchor; from: number } | null,
  ) {
    if (snapshot) this.hold(snapshot.anchor, snapshot.from)
    else this.publish()
  }

  componentWillUnmount() {
    this.observer?.disconnect()
    delete document.documentElement.dataset.globalBanner
    document.documentElement.style.removeProperty('--global-banner-h')
  }

  render() {
    return (
      <div
        ref={(node) => {
          this.slot = node
        }}
        data-testid="global-banner"
        data-show={this.props.show || undefined}
        className="global-banner min-w-0"
      >
        {this.props.show ? this.props.children : null}
      </div>
    )
  }
}
