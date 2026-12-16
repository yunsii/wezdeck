// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-row.tsx web/src/features/session-row-motion.tsx web/src/lib/slide-indicator.tsx web/src/features/session-chat-row.tsx
// covers: web/src/features/session-list.tsx web/src/features/ticket-keys.tsx web/src/styles/deck.css
import type { Page } from '@playwright/test'
import { describe, expect, it } from 'vitest'
import { showHandled } from './list-fold'
import { attention, base, stabilityStack, token } from './split-list-fixture'
import type { LayerInfo } from './split-list-fixture'

/** a finger's press and lift on a phone row: while held, no press colour
 *  under the last-opened mark that follows on the lift (2026-12-11, phone:
 *  press + mark stacked into a darker flash) */
async function tapHeldPlain(page: Page, selector: string) {
  const box = (await page.locator(selector).boundingBox())!
  const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints,
  })
  await page.waitForTimeout(80)
  // headless Chrome sets no :active for an emulated touch; force it
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector,
  })
  await cdp.send('CSS.forcePseudoState', {
    nodeId,
    forcedPseudoClasses: ['active'],
  })
  const held = await page
    .locator(selector)
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
  expect(held, 'touch-held row fill').toBe('rgba(0, 0, 0, 0)')
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
}

describe.runIf(attention)("The open row's tint", () => {
  const stack = stabilityStack()

  // 2026-12-11: the open row tints itself and switches at once, wide as on
  // a phone — the block that slid from row to row (12-10) lit the target
  // first and read as unnatural. No frame shows two rows or none, near or
  // far, by key or click; the switch promotes no row to a layer.
  it("the open row's tint switches at once, near and far, adding no row layer", async () => {
    const context = await stack.browser.newContext({
      viewport: { width: 1292, height: 866 },
      deviceScaleFactor: 2.625,
    })
    const page = await context.newPage()
    await showHandled(page)
    const cdp = await context.newCDPSession(page)
    await page.goto(
      `${base}/zh/console/sessions/st-short?remote=1#pair=${token}`,
    )
    await page.locator('[data-session=st-watch]').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(600)
    await page.mouse.move(900, 400)
    expect(
      await page
        .locator('[data-testid=session-chats] [data-slide-indicator]')
        .count(),
      'no sliding block',
    ).toBe(0)

    /** the rows painted in the open tint, every frame for `ms` after `act` */
    const framesOf = async (act: () => Promise<void>, ms = 300) => {
      await page.evaluate((span) => {
        const list = document.querySelector('[data-testid=session-chats]')!
        const probe = document.createElement('i')
        probe.style.backgroundColor =
          'color-mix(in srgb, var(--list-row-accent) var(--row-tint-open), transparent)'
        list.append(probe)
        const open = getComputedStyle(probe).backgroundColor
        probe.remove()
        const out: Array<string> = []
        ;(window as unknown as { __tint: typeof out }).__tint = out
        const until = performance.now() + span
        const step = () => {
          out.push(
            [
              ...list.querySelectorAll<HTMLElement>(
                'li:not([data-leaving]) [data-session]',
              ),
            ]
              .filter((el) => getComputedStyle(el).backgroundColor === open)
              .map((el) => el.dataset.session)
              .join('+'),
          )
          if (performance.now() < until) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }, ms)
      await act()
      await page.waitForTimeout(ms + 100)
      return page.evaluate(
        () => (window as unknown as { __tint: Array<string> }).__tint,
      )
    }
    /** every frame shows exactly the old row or the new one */
    const switched = (frames: Array<string>, from: string, to: string) => {
      expect(
        frames.every((f) => f === from || f === to),
        frames.join(' '),
      ).toBe(true)
      const at = frames.indexOf(to)
      expect(at, frames.join(' ')).toBeGreaterThanOrEqual(0)
      expect(
        frames.slice(at).every((f) => f === to),
        frames.join(' '),
      ).toBe(true)
    }

    await cdp.send('LayerTree.enable')
    let layers: Array<LayerInfo> = []
    cdp.on('LayerTree.layerTreeDidChange', (ev) => {
      if (ev.layers) layers = ev.layers
    })
    const overlap = async () => {
      let n = 0
      for (const layer of layers) {
        const res = await cdp
          .send('LayerTree.compositingReasons', { layerId: layer.layerId })
          .catch(() => ({ compositingReasonIds: [] as Array<string> }))
        if (res.compositingReasonIds.some((r) => /Overlap/.test(r))) n++
      }
      return n
    }
    await page.waitForTimeout(100)
    const overlapBefore = await overlap()
    let overlapDuring = -1
    const near = await framesOf(async () => {
      await page.keyboard.press('j')
      await page.waitForTimeout(60)
      overlapDuring = await overlap()
    })
    switched(near, 'st-short', 'st-tall')
    expect(overlapDuring).toBeLessThanOrEqual(overlapBefore)

    // far away, by a click: the same single step
    const ids = await page
      .locator(
        '[data-testid=session-chats] li:not([data-leaving]) [data-session]',
      )
      .evaluateAll((els) =>
        els.map((el) => (el as HTMLElement).dataset.session!),
      )
    const farId = ids[Math.min(ids.length - 1, ids.indexOf('st-tall') + 4)]
    expect(farId).not.toBe('st-tall')
    const far = await framesOf(() =>
      page
        .locator(`[data-testid=session-chats] [data-session="${farId}"]`)
        .click(),
    )
    switched(far, 'st-tall', farId)
    await context.close()
  }, 60_000)

  it('a phone tap draws no sliding block: the last-opened mark alone moves', async () => {
    // 2026-12-11, the phone's own frames (host diag watch): the wide split's
    // block appeared on the tapped row over the mark as the page pushed, and
    // was gone on the way back — the row switched twice
    const context = await stack.browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      hasTouch: true,
      isMobile: true,
    })
    const page = await context.newPage()
    await showHandled(page)
    await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
    await page.locator('[data-session=st-tall]').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(600)
    await page.evaluate(() => {
      const seen: Array<string> = []
      const frames: Array<string> = []
      ;(window as unknown as { __seen: Array<string> }).__seen = seen
      ;(window as unknown as { __frames: Array<string> }).__frames = frames
      const until = performance.now() + 1500
      const step = () => {
        for (const block of document.querySelectorAll<HTMLElement>(
          '[data-testid=session-chats] [data-slide-indicator]',
        )) {
          const r = block.getBoundingClientRect()
          if (getComputedStyle(block).visibility !== 'hidden' && r.height > 0)
            seen.push(`${Math.round(r.top)}/${Math.round(r.height)}`)
        }
        const mark = document.querySelector<HTMLElement>(
          '[data-testid=session-chats] [data-session]:has(> .session-selection:not([data-slide-indicator]))',
        )
        frames.push(
          `${location.pathname.split('/').pop()}:${mark?.dataset.session ?? ''}`,
        )
        if (performance.now() < until) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
    await tapHeldPlain(
      page,
      '[data-testid=session-chats] [data-session=st-tall]',
    )
    await page.waitForURL('**/sessions/st-tall**')
    await page.waitForTimeout(1600)
    const seen = await page.evaluate(
      () => (window as unknown as { __seen: Array<string> }).__seen,
    )
    expect(seen, 'sliding block frames on a phone').toEqual([])
    // the list is on screen with the tapped row marked before the URL
    // changes: Android's back swipe shows the list as it was left
    const frames = await page.evaluate(
      () => (window as unknown as { __frames: Array<string> }).__frames,
    )
    const pushed = frames.findIndex((f) => f.startsWith('st-tall:'))
    expect(pushed, frames.join(' ')).toBeGreaterThan(0)
    expect(frames.slice(0, pushed), frames.join(' ')).toContain(
      'sessions:st-tall',
    )
    await page.goBack()
    await page.locator('[data-session=st-tall]').waitFor()
    const marked = await page
      .locator('[data-testid=session-chats] .session-selection')
      .evaluateAll((els) =>
        els
          .filter((el) => !el.hasAttribute('data-slide-indicator'))
          .map(
            (el) => el.closest<HTMLElement>('[data-session]')?.dataset.session,
          ),
      )
    expect(marked).toEqual(['st-tall'])
    await context.close()
  }, 60_000)
})
