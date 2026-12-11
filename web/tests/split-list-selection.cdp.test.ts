// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-row-motion.tsx web/src/lib/slide-indicator.tsx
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

  // 2026-12-10: the open row's tint is one block that slides from the old row
  // to the new (RowSelectionIndicator), drawn above the rows so no row is
  // promoted over it (Overlap) — the 12-03 glide under the rows flickered
  // them on HiDPI. A jump past ~3 rows fades in at the row instead.
  it("the open row's tint slides to the next row and fades in far away, adding no row layer", async () => {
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

    const rowTop = (id: string) =>
      page
        .locator(`[data-testid=session-chats] [data-session="${id}"]`)
        .evaluate((el) => el.getBoundingClientRect().top)
    /** the block's top and opacity every frame for `ms` after `act` */
    const framesOf = async (act: () => Promise<void>, ms = 400) => {
      await page.evaluate((span) => {
        const out: Array<[number, number]> = []
        ;(window as unknown as { __slide: typeof out }).__slide = out
        const block = document.querySelector<HTMLElement>(
          '[data-row-indicator] > [data-slide-indicator]',
        )!
        const until = performance.now() + span
        const step = () => {
          out.push([
            block.getBoundingClientRect().top,
            Number(getComputedStyle(block).opacity),
          ])
          if (performance.now() < until) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }, ms)
      await act()
      await page.waitForTimeout(ms + 100)
      return page.evaluate(
        () =>
          (window as unknown as { __slide: Array<[number, number]> }).__slide,
      )
    }
    const block = page.locator('[data-row-indicator] > [data-slide-indicator]')
    const blockTop = () =>
      block.evaluate((el) => el.getBoundingClientRect().top)
    // on the open row
    expect(
      Math.abs((await blockTop()) - (await rowTop('st-short'))),
    ).toBeLessThan(1)

    // the next row: it moves there over several frames, one way
    const from = await rowTop('st-short')
    const to = await rowTop('st-tall')
    await cdp.send('LayerTree.enable')
    let layers: Array<LayerInfo> = []
    cdp.on('LayerTree.layerTreeDidChange', (ev) => {
      if (ev.layers) layers = ev.layers
    })
    const overlapNames: Array<Array<string>> = []
    const overlap = async () => {
      let n = 0
      const names: Array<string> = []
      for (const layer of layers as Array<
        LayerInfo & { backendNodeId?: number }
      >) {
        const res = await cdp
          .send('LayerTree.compositingReasons', { layerId: layer.layerId })
          .catch(() => ({ compositingReasonIds: [] as Array<string> }))
        if (res.compositingReasonIds.some((r) => /Overlap/.test(r))) {
          n++
          const node = layer.backendNodeId
            ? await cdp
                .send('DOM.describeNode', {
                  backendNodeId: layer.backendNodeId,
                })
                .then(
                  (d) =>
                    `${d.node.nodeName}.${(d.node.attributes ?? []).join(' ').slice(0, 120)}`,
                )
                .catch(() => '?')
            : 'none'
          names.push(`${node} [${res.compositingReasonIds.join(',')}]`)
        }
      }
      overlapNames.push(names)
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
    const tops = near.map(([top]) => top)
    const between = tops.filter(
      (top) => top > Math.min(from, to) + 1 && top < Math.max(from, to) - 1,
    )
    expect(
      between.length,
      `frames between: ${tops.join(',')}`,
    ).toBeGreaterThanOrEqual(2)
    const dir = Math.sign(to - from)
    for (let i = 1; i < tops.length; i++)
      expect((tops[i] - tops[i - 1]) * dir).toBeGreaterThanOrEqual(-0.5)
    expect(Math.abs(tops[tops.length - 1] - to)).toBeLessThan(1)
    // no row was promoted over the moving block
    expect(
      overlapDuring,
      JSON.stringify(overlapNames, null, 1),
    ).toBeLessThanOrEqual(overlapBefore)

    // far away (past ~3 rows): no sweep over the rows between — it appears
    // on the row and fades in
    const rows = await page
      .locator(
        '[data-testid=session-chats] li:not([data-leaving]) [data-session]',
      )
      .evaluateAll((els) =>
        els.map(
          (el) =>
            [
              (el as HTMLElement).dataset.session!,
              el.getBoundingClientRect().top,
            ] as const,
        ),
      )
    const here = await rowTop('st-tall')
    const target = rows.find(([, top]) => Math.abs(top - here) > 260)
    expect(target, 'a row more than 3 rows away').toBeTruthy()
    const [farId, farTop] = target!
    const far = await framesOf(() =>
      page
        .locator(`[data-testid=session-chats] [data-session="${farId}"]`)
        .click(),
    )
    const moved = far.filter(([top]) => Math.abs(top - here) > 1)
    expect(
      moved.every(([top]) => Math.abs(top - farTop) < 1),
      `no frame between: ${far.map(([t]) => t).join(',')}`,
    ).toBe(true)
    expect(far.some(([, opacity]) => opacity > 0 && opacity < 1)).toBe(true)
    // settles opaque (a loaded stack can end the sampling mid-fade)
    await expect
      .poll(() =>
        page
          .locator('[data-testid=session-chats] > [data-slide-indicator]')
          .evaluate((el) => getComputedStyle(el).opacity),
      )
      .toBe('1')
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
