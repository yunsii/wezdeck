// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-stream.ts web/src/features/chat-thread.tsx
// covers: web/src/features/chat-scroll.ts web/src/features/chat-markdown.tsx
// covers: web/src/features/chat-turn.tsx web/src/features/chat-landing.ts
// covers: web/src/features/chat-jump-trace.ts web/src/features/chat-grow.tsx
import { chromium } from '@playwright/test'
import type { Browser, Locator } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A long reply arriving (交互调试 › 回复浅色先出再变深), measured every
// frame: it arrives whole (chat-stream.ts), so a reader following the bottom
// stops at its top instead of being carried past its start to its end.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Streaming reply', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('a long reply stops the reader at its top, and stays there', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#stream`)
    const demo = page.getByTestId('stream-demo')
    await demo.waitFor({ timeout: 20_000 })
    expect(await demo.getAttribute('data-pinned'), 'following').toBe('true')
    // every painted frame for 2 s from the reply's arrival (it arrives 1.8 s
    // in, after the landing): where its top is in the scroller
    const frames = await paintedFrames(demo)
    const tops = frames.map((f) => f.top)
    const late = frames.filter((f) => f.at - frames[0].at > 600)
    const lateTops = late.map((f) => f.top)
    console.log(
      `stream: frames=${frames.length} first top=${tops[0]?.toFixed(0)} late tops ${Math.min(...lateTops).toFixed(0)}..${Math.max(...lateTops).toFixed(0)} height=${frames[0]?.height.toFixed(0)}`,
    )
    // taller than the screen: followed at the bottom it would carry the
    // reader past its start; instead its top lands under the header
    expect(frames[0].height).toBeGreaterThan(frames[0].screen)
    expect(Math.min(...lateTops)).toBeGreaterThanOrEqual(-2)
    expect(Math.max(...lateTops)).toBeLessThan(40)
    // and stays: it no longer follows the bottom (回到最新 counts below)
    expect(Math.max(...lateTops) - Math.min(...lateTops)).toBeLessThan(8)
    expect(await demo.getAttribute('data-pinned')).toBe('false')
    // 重放 stops at the new reply's top again
    await page.getByTestId('stream-replay').click()
    await expect
      .poll(
        () =>
          page.getByTestId('stream-demo').evaluate((root) => {
            const el = root.querySelector<HTMLElement>('.overflow-y-auto')
            const reply = root.querySelector('[data-msg="5"]')
            if (!el || !reply?.firstElementChild) return null
            return Math.round(
              reply.firstElementChild.getBoundingClientRect().top -
                el.getBoundingClientRect().top,
            )
          }),
        { timeout: 6_000 },
      )
      .toBeLessThan(40)
    await context.close()
  })

  it('tool calls arriving leave the turn line where it is', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#tools-arriving`)
    const demo = page.getByTestId('tools-demo')
    await demo.waitFor({ timeout: 20_000 })
    // the first screen lands without easing (calls arrive from 0.7 s in):
    // the open used to reveal the bottom of a running session like a scroll.
    // Judged on the component's own clock (data-landing-until), not from
    // when this test began to watch: under load it begins late and saw the
    // calls after landing ease, as they should.
    const landing = await demo.evaluate(
      (root) =>
        new Promise<{ until: number; firstEase: number | null }>((done) => {
          const tick = (now: number) => {
            const box = root.querySelector<HTMLElement>('[data-landing-until]')
            const until = Number(box?.dataset.landingUntil ?? NaN)
            if (box?.hasAttribute('data-growing'))
              return done({ until, firstEase: now })
            if (Number.isFinite(until) && now > until + 300)
              return done({ until, firstEase: null })
            requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }),
    )
    expect(Number.isFinite(landing.until), 'landing window exposed').toBe(true)
    if (landing.firstEase !== null)
      expect(
        landing.firstEase,
        'no easing while the first screen lands',
      ).toBeGreaterThanOrEqual(landing.until)
    // every frame while the calls arrive (8 × 700 ms)
    const lines = await demo.evaluate(
      (root) =>
        new Promise<Array<number>>((done) => {
          const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
          const out: Array<number> = []
          const begin = performance.now()
          const tick = (now: number) => {
            const line = root.querySelector('[data-activity]')
            if (line)
              out.push(
                line.getBoundingClientRect().top -
                  el.getBoundingClientRect().top,
              )
            if (now - begin < 6_500) requestAnimationFrame(tick)
            else done(out)
          }
          requestAnimationFrame(tick)
        }),
    )
    // after the first call pushed the thread past the screen
    const settled = lines.slice(Math.floor(lines.length / 4))
    const spread = Math.max(...settled) - Math.min(...settled)
    console.log(
      `tools: frames=${lines.length} turn-line spread=${spread.toFixed(1)}px`,
      lines
        .map((v) => Math.round(v))
        .filter((v, i, a) => v !== a[i - 1])
        .join(','),
    )
    expect(spread).toBeLessThan(2)
    await context.close()
  })

  // A call arrives while the thread follows the bottom, and the reader
  // scrolls up in the same moment: the bottom-follow scheduled for that
  // arrival (two frames / 150 ms later) used to run anyway and pull them
  // back down — 「翻历史时突然到底」 (2026-12-01). Then the jump trace itself:
  // content below shrinking clamps the scroll to the bottom, an `external`
  // chat-jump.
  it('scrolling up as a call arrives stays up; jumps to the bottom are traced', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 480 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#tools-arriving`)
    const demo = page.getByTestId('tools-demo')
    await demo.waitFor({ timeout: 20_000 })
    await page.waitForTimeout(2_000) // a few calls in, following the bottom
    const result = await demo.evaluate(
      (root) =>
        new Promise<{ room: number; gap: number } | { error: string }>(
          (done) => {
            const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
            const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop
            if (gap() > 4) return done({ error: `not at bottom: ${gap()}` })
            const count = () => root.querySelectorAll('[data-msg]').length
            const before = count()
            const observer = new MutationObserver(() => {
              if (count() === before) return
              observer.disconnect()
              // the reader's wheel, in the same task as the arrival
              el.dispatchEvent(
                new WheelEvent('wheel', { deltaY: -800, bubbles: true }),
              )
              el.scrollTop = 0
              setTimeout(
                () =>
                  done({
                    room: el.scrollHeight - el.clientHeight,
                    gap: gap(),
                  }),
                500,
              )
            })
            observer.observe(root, { childList: true, subtree: true })
            setTimeout(() => done({ error: 'no call arrived' }), 3_000)
          },
        ),
    )
    if ('error' in result) throw new Error(result.error)
    expect(result.room, 'the thread scrolls far enough').toBeGreaterThan(300)
    expect(result.gap, 'still up where the reader went').toBeGreaterThan(300)
    // Off the bottom, the live thread's grow box (chat-grow.tsx: SmoothGrow
    // outer > inner > item) lets go of its held height. Held, earlier
    // messages mounting above could not grow the page and the browser's
    // scroll anchoring clamped the reader to the bottom (phone, 2026-12-02;
    // reproduced in ego, gap 1308 → 1 — headless Chromium does not anchor
    // that mount, so this checks the release itself).
    await expect
      .poll(() =>
        demo.evaluate(
          (root) =>
            root.querySelector<HTMLElement>('[data-msg]')!.parentElement!
              .parentElement!.style.height,
        ),
      )
      .toBe('')
    // a block below the reader goes away: the browser clamps to the bottom
    await demo.evaluate(async (root) => {
      const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
      const block = document.createElement('div')
      block.style.height = '1500px'
      el.appendChild(block)
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true }))
      el.scrollTop = el.scrollHeight - el.clientHeight - 1000
      await new Promise((r) => setTimeout(r, 300))
      block.remove()
      await new Promise((r) => setTimeout(r, 300))
    })
    const jumps = await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'))
      const saved = JSON.parse(
        localStorage.getItem('wezdeck-trace-previous') ?? '{}',
      ) as { events?: Array<{ kind: string; data?: Record<string, unknown> }> }
      return (saved.events ?? [])
        .filter((event) => event.kind === 'chat-jump')
        .map((event) => event.data)
    })
    expect(jumps, 'only the clamp jumped to the bottom').toHaveLength(1)
    expect(jumps[0]).toMatchObject({ source: 'external', pinned: false })
    expect(Number(jumps[0]?.fromGap)).toBeGreaterThanOrEqual(300)
    await context.close()
  })
})

type Frame = { at: number; top: number; height: number; screen: number }

/** the new reply's top in the scroller and its height, each frame once painted */
function paintedFrames(demo: Locator) {
  return demo.evaluate(
    (root) =>
      new Promise<Array<Frame>>((done) => {
        const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
        const out: Array<Frame> = []
        const painted = new MessageChannel()
        let start = 0
        let at = 0
        painted.port1.onmessage = () => {
          const reply = root.querySelector('[data-msg="5"]')?.firstElementChild
          if (reply) {
            start ||= at
            const box = reply.getBoundingClientRect()
            out.push({
              at,
              top: box.top - el.getBoundingClientRect().top,
              height: box.height,
              screen: el.clientHeight,
            })
          }
          if (!start || at - start < 2_000) requestAnimationFrame(tick)
          else done(out)
        }
        const tick = (now: number) => {
          at = now
          painted.port2.postMessage(0)
        }
        requestAnimationFrame(tick)
      }),
  )
}
