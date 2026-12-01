// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-landing.ts web/src/features/chat-scroll.ts
// covers: web/src/features/chat-sticky.tsx web/src/features/chat-thread.tsx
// covers: web/src/features/console-sessions.tsx
// covers: web/src/features/console-interactions-landing.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Opening a newly completed (`done`) conversation whose latest reply is taller
// than the viewport (交互调试 › 进入会话的长回复落点): lands at the start of
// that reply (below StickyPrompt) instead of showing only its tail, stays still
// as progressive hydration fills earlier messages above, and tapping 最新 jumps
// to the bottom and re-pins. Later visits (`idle`) with the same long reply
// land directly at the bottom.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

function stickyTextOffset(node: Element) {
  const summaryText = node
    .closest('.overflow-y-auto')!
    .querySelector('.sticky-summary-text')!
  const style = getComputedStyle(node)
  return (
    summaryText.getBoundingClientRect().left -
    node.getBoundingClientRect().left -
    parseFloat(style.paddingLeft)
  )
}

describe('Opening a session lands on a long latest reply only when newly done', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('done lands at the start of a tall latest reply; idle lands at the bottom', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#long-reply-land`)
    const doneDemo = page.getByTestId('landing-done-demo')
    const idleDemo = page.getByTestId('landing-idle-demo')
    await doneDemo.waitFor({ timeout: 20_000 })
    // settle the initial tail; earlier messages mount when the reader nears top
    await page.waitForTimeout(900)

    expect(
      await doneDemo.getAttribute('data-pinned'),
      'newly done tall latest reply starts unpinned',
    ).toBe('false')
    expect(
      await idleDemo.getAttribute('data-pinned'),
      'idle reopen with the same tall reply lands pinned at bottom',
    ).toBe('true')

    const doneBox = await doneDemo.evaluate((root) => {
      const scroller = root.querySelector<HTMLElement>('.overflow-y-auto')
      const msgs = Array.from(root.querySelectorAll<HTMLElement>('[data-msg]'))
      const last = msgs.at(-1)
      if (!scroller || !last) throw new Error('missing scroller or message')
      const sticky = root.querySelector<HTMLElement>(
        '[data-testid=sticky-prompt]',
      )
      const sr = scroller.getBoundingClientRect()
      const lr = last.getBoundingClientRect()
      const str = sticky?.getBoundingClientRect()
      return {
        rendered: msgs.length,
        scrollerTop: Math.round(sr.top),
        lastTop: Math.round(lr.top),
        stickyBottom: str ? Math.round(str.bottom) : null,
        scrollTop: Math.round(scroller.scrollTop),
        maxScroll: Math.round(scroller.scrollHeight - scroller.clientHeight),
      }
    })
    expect(doneBox.rendered).toBe(6)
    // latest reply's start is in view, not clipped above the viewport
    expect(doneBox.lastTop).toBeGreaterThanOrEqual(doneBox.scrollerTop)
    // and sits cleanly below StickyPrompt without overlap
    expect(doneBox.stickyBottom).not.toBeNull()
    expect(doneBox.lastTop).toBeGreaterThanOrEqual(
      (doneBox.stickyBottom ?? 0) - 2,
    )
    // reply genuinely extends past the bottom (we are not at the tail)
    expect(doneBox.maxScroll - doneBox.scrollTop).toBeGreaterThan(100)

    // tapping 最新 jumps to the bottom and re-pins
    await page.getByTestId('landing-done-demo-jump').click()
    await expect
      .poll(() => doneDemo.getAttribute('data-pinned'), { timeout: 5_000 })
      .toBe('true')
    await expect
      .poll(
        () =>
          doneDemo.evaluate((root) => {
            const scroller = root.querySelector<HTMLElement>('.overflow-y-auto')
            if (!scroller) return -1
            return Math.round(
              scroller.scrollHeight -
                scroller.clientHeight -
                scroller.scrollTop,
            )
          }),
        { timeout: 5_000 },
      )
      .toBeLessThan(8)

    // idle demo sits at its real bottom
    const idleLeft = await idleDemo.evaluate((root) => {
      const scroller = root.querySelector<HTMLElement>('.overflow-y-auto')
      if (!scroller) return -1
      return Math.round(
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
      )
    })
    expect(idleLeft).toBeLessThan(8)

    await context.close()
  })

  it('hands keyboard focus to the original bubble after reaching it', async () => {
    const context = await browser.newContext({
      viewport: { width: 347, height: 714 },
      locale: 'zh-CN',
    })
    try {
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/me/interactions#long-reply-land`)
      const demo = page.getByTestId('landing-done-demo')
      const sticky = demo.getByTestId('sticky-prompt')
      await sticky.waitFor()
      await page.waitForTimeout(900)
      expect(
        await sticky.evaluate(
          (node) => getComputedStyle(node.parentElement!).opacity,
        ),
      ).toBe('1')
      const original = demo.locator('[data-user-at][data-sticky-source]')
      expect(await original.count()).toBe(1)
      expect(
        await original.evaluate((node) => getComputedStyle(node).clipPath),
      ).toBe('none')
      expect(
        await sticky.evaluate(
          (node) => getComputedStyle(node.parentElement!).backgroundColor,
        ),
      ).toBe('rgba(0, 0, 0, 0)')
      expect(Math.abs(await original.evaluate(stickyTextOffset))).toBeLessThan(
        1,
      )
      const handoff = await original.evaluate(async (node) => {
        const scroll = node.closest<HTMLElement>('.overflow-y-auto')!
        const summary = scroll.querySelector(
          '[data-testid=sticky-prompt]',
        )!.parentElement!
        const savedTop = scroll.scrollTop
        scroll.style.overflowAnchor = 'none'
        const extraLines = document.createElement('span')
        extraLines.textContent =
          '\n补充手机窄屏时的行为。\n最后说明怎么回到最新消息。'
        node.append(extraLines)
        const nextPaint = () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
        await nextPaint()
        const sample = async (overlap: number) => {
          scroll.scrollTo({
            top:
              scroll.scrollTop +
              node.getBoundingClientRect().bottom -
              summary.getBoundingClientRect().top -
              overlap,
            behavior: 'instant',
          })
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
          )
          return {
            height: node.getBoundingClientRect().height,
            summaryOpacity: Number(getComputedStyle(summary).opacity),
            textOpacity: Number(
              getComputedStyle(summary.querySelector('.sticky-summary-text')!)
                .opacity,
            ),
            sourceOpacity: Number(getComputedStyle(node).opacity),
          }
        }
        await sample(-4)
        const first = await sample(20)
        const next = await sample(37)
        const reversed = await sample(20)
        extraLines.remove()
        scroll.scrollTo({ top: savedTop, behavior: 'instant' })
        scroll.style.removeProperty('overflow-anchor')
        return { first, next, reversed }
      })
      expect(handoff.first.height).toBeGreaterThan(70)
      expect(handoff.next.height).toBe(handoff.first.height)
      expect(handoff.first.summaryOpacity).toBe(1)
      expect(handoff.first.textOpacity).toBeGreaterThan(0)
      expect(handoff.first.textOpacity).toBeLessThan(1)
      expect(handoff.first.sourceOpacity).toBeGreaterThan(0)
      expect(handoff.next.textOpacity).toBe(0)
      expect(handoff.next.summaryOpacity).toBeGreaterThan(0)
      expect(handoff.next.summaryOpacity).toBeLessThan(1)
      expect(handoff.next.sourceOpacity).toBeGreaterThan(0)
      const coverage =
        handoff.next.summaryOpacity +
        (1 - handoff.next.summaryOpacity) * handoff.next.sourceOpacity
      expect(coverage).toBeGreaterThan(0.9)
      expect(handoff.reversed).toEqual(handoff.first)
      await sticky.focus()
      await page.keyboard.press('Enter')
      const target = demo.locator('[data-user-at].chat-flash')
      await target.waitFor({ timeout: 4_000 })
      expect(await sticky.count()).toBe(0)
      expect(await original.count()).toBe(0)
      const atTarget = await target.evaluate((node) => ({
        focused: node === document.activeElement,
        offset:
          node.getBoundingClientRect().top -
          node.closest('.overflow-y-auto')!.getBoundingClientRect().top,
      }))
      expect(atTarget.focused).toBe(true)
      expect(atTarget.offset).toBeGreaterThanOrEqual(0)
      expect(atTarget.offset).toBeLessThan(24)
      const ring = await target.evaluate((node) => {
        const animation = node
          .getAnimations()
          .find(
            (item) =>
              item instanceof CSSAnimation &&
              item.animationName === 'chat-flash',
          )
        if (!animation) throw new Error('missing chat-flash animation')
        animation.pause()
        animation.currentTime = 325
        const shadow = getComputedStyle(node).boxShadow
        animation.play()
        return shadow
      })
      expect(ring).toContain('inset')
      await sticky.waitFor({ state: 'detached' })
    } finally {
      await context.close()
    }
  })
})
