// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-stream.ts web/src/features/chat-thread.tsx
// covers: web/src/features/chat-scroll.ts web/src/features/chat-markdown.tsx
// covers: web/src/features/chat-turn.tsx web/src/features/chat-landing.ts
// covers: web/src/features/chat-jump-trace.ts web/src/features/chat-grow.tsx
// covers: web/src/features/chat-tools.tsx web/src/components/deck/led.tsx
// covers: web/src/styles/chat.css
import { chromium } from '@playwright/test'
import type { Browser, Locator, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A long reply streaming in (交互调试 › 长回复流式写出), measured every
// frame: the reply's box grows smoothly and the turn line under it (运行中)
// stays where it is — it used to drop a line and glide back on every wrap.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Streaming reply', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('a long reply grows smoothly while the turn line stays put', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#stream`)
    const demo = page.getByTestId('stream-demo')
    await demo.waitFor({ timeout: 20_000 })
    // the growing box clips only its bottom: list markers hang to its left
    await expect
      .poll(
        () =>
          demo.evaluate((root) => {
            const box = root.querySelector<HTMLElement>('[data-growing]')
            return box ? getComputedStyle(box).overflowX : 'none yet'
          }),
        { timeout: 5_000 }, // the reply arrives 1.8 s in, after the landing
      )
      .toBe('visible')
    // every frame for 3.5 s from the reply's arrival: where the turn line
    // sits in the scroller, and how much of the reply is laid out. Read
    // after the frame is painted (a task posted from rAF): read inside rAF,
    // a busy frame could run the box's own easing step first, and that read
    // the box grown but the scroller not yet held (its ResizeObserver runs
    // later in the frame) — a turn line off by that frame's growth (6–11 px
    // in a loaded gate) that was never on screen (≤1 px painted, CPU ×6).
    const frames = await paintedFrames(demo)
    // once the reply has started growing past a screen's worth of motion
    const settled = frames.slice(20)
    const lines = settled.map((f) => f.line)
    const spread = Math.max(...lines) - Math.min(...lines)
    const grew = (settled.at(-1)?.reply ?? 0) - (settled[0]?.reply ?? 0)
    console.log(
      `stream: frames=${frames.length} turn-line spread=${spread.toFixed(1)}px reply grew=${grew.toFixed(0)}px`,
    )
    expect(grew).toBeGreaterThan(100)
    // not even a fraction: a fractional box height left the line 0–1 px off
    // each frame, which read as a shimmer on a phone (2026-12-11)
    expect(spread).toBeLessThan(0.1)
    // the reply's height steps: no single 60 Hz frame jumps a whole line
    // (a dropped frame catches up two frames' easing at once)
    const steps = settled.slice(1).map((f, i) => {
      const prev = settled[i]
      const frames60 = Math.max(1, Math.round((f.at - prev.at) / 16.7))
      return (f.reply - prev.reply) / frames60
    })
    expect(Math.max(...steps)).toBeLessThan(14)
    // each batch inks in, pale to dark, and the ink runs its course: when
    // Streamdown's own fade ran, every growth of the text marked the earlier
    // characters shown, so at most ~11 were ever mid-fade (most frames 0)
    const inking = settled.map((f) => f.inking).sort((a, b) => a - b)
    const median = inking[Math.floor(inking.length / 2)] ?? 0
    console.log(`stream: characters inking median=${median}`)
    expect(median).toBeGreaterThan(15)
    // the box's per-frame --grow-fresh reaches its veil only: inherited, it
    // restyled the whole thread every frame, most of a phone's frame on a
    // long reply (2026-12-31)
    const easing = settled.filter((f) => f.fresh.box > 0)
    expect(easing.length).toBeGreaterThan(0)
    expect(easing.every((f) => f.fresh.reply === 0)).toBe(true)
    expect(Math.max(...easing.map((f) => f.fresh.veil))).toBeGreaterThan(0)
    // 重放 streams it again (a remounted thread used to show it whole)
    await page.getByTestId('stream-replay').click()
    await expect
      .poll(
        () =>
          page
            .getByTestId('stream-demo')
            .evaluate((root) => root.querySelector('[data-growing]') !== null),
        { timeout: 5_000 },
      )
      .toBe(true)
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
    // what arrives enters under a paint-only veil: an opacity / transform
    // entrance was a GPU layer that flickered the newest row's text on a
    // HiDPI phone each time a call came in (2026-12-11)
    const layersDuring = await watchAnimatedLayers(page)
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
    // not even a fraction: a fractional box height left the line 0–1 px off
    // each frame, which read as a shimmer on a phone (2026-12-11)
    expect(spread).toBeLessThan(0.1)
    expect(
      await layersDuring(),
      'no animated GPU layer while calls arrive',
    ).toBe(0)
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

type Frame = {
  at: number
  line: number
  reply: number
  inking: number
  /** px of --grow-fresh on the easing box and inside it, the veil's height */
  fresh: { box: number; reply: number; veil: number }
}

/** the turn line's place and the reply's height, each frame once painted */
function paintedFrames(demo: Locator) {
  return demo.evaluate(
    (root) =>
      new Promise<Array<Frame>>((done) => {
        const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
        const box = root.querySelector<HTMLElement>('[data-grow-box]')
        const px = (value: string) => Number.parseFloat(value) || 0
        const out: Array<Frame> = []
        const painted = new MessageChannel()
        let start = 0
        let at = 0
        painted.port1.onmessage = () => {
          const line = root.querySelector('[data-activity]')
          const reply = root.querySelector('[data-msg="5"]')
          if (line && reply) {
            start ||= at
            out.push({
              at,
              line:
                line.getBoundingClientRect().top -
                el.getBoundingClientRect().top,
              // what shows: the easing box around the thread's items
              reply: (
                reply.parentElement?.parentElement ?? reply
              ).getBoundingClientRect().height,
              // characters still pale or darkening (useInk): rgba(…, a) or
              // oklab(… / a) as color-mix computes
              inking: [...reply.querySelectorAll('[data-sd-animate]')].filter(
                (char) => {
                  const m = /rgba\([^)]*,\s*([\d.]+)\)|\/\s*([\d.]+)\s*\)/.exec(
                    getComputedStyle(char).color,
                  )
                  return m !== null && Number(m[1] || m[2]) < 0.95
                },
              ).length,
              fresh: {
                box: px(
                  getComputedStyle(box!).getPropertyValue('--grow-fresh'),
                ),
                reply: px(
                  getComputedStyle(reply).getPropertyValue('--grow-fresh'),
                ),
                veil: px(getComputedStyle(box!, '::after').height),
              },
            })
          }
          if (!start || at - start < 3_500) requestAnimationFrame(tick)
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

/**
 * Counts animated GPU layers (CDP LayerTree, Active*Animation) every 150 ms
 * until the returned stop is called, which resolves to the most seen at once.
 */
async function watchAnimatedLayers(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('LayerTree.enable')
  let layers: Array<{ layerId: string }> = []
  cdp.on('LayerTree.layerTreeDidChange', (ev) => {
    if (ev.layers) layers = ev.layers
  })
  const state = { on: true, max: 0 }
  const loop = (async () => {
    while (state.on) {
      let n = 0
      for (const layer of layers) {
        const res = await cdp
          .send('LayerTree.compositingReasons', { layerId: layer.layerId })
          .catch(() => ({ compositingReasonIds: [] as Array<string> }))
        if (res.compositingReasonIds.some((r) => /Active.*Animation/.test(r)))
          n++
      }
      state.max = Math.max(state.max, n)
      await page.waitForTimeout(150)
    }
  })()
  return async () => {
    state.on = false
    await loop
    return state.max
  }
}
