// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-thread.tsx web/src/features/chat-progressive.ts web/src/styles/chat.css
// Optional real-transcript regression: WEZDECK_JITTER_IDS=id1,id2 on a
// throwaway remote-test-stack.sh instance, with both sessions marked idle.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ids = (process.env.WEZDECK_JITTER_IDS ?? '').split(',').filter(Boolean)
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const base = process.env.WEZDECK_REMOTE_URL ?? 'http://127.0.0.1:3018'
const socket = join(mkdtempSync(join(tmpdir(), 'wd-jitter-')), 'sock')
type ItemRect = { index: string; y: number; height: number }
type Frame = {
  id: string
  items: Array<ItemRect>
  scrollHeight: number
  rendered: number
}

describe.runIf(ids.length === 2 && attention)('Codex switch diagnostic', () => {
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args])
      .toString()
      .trim()
  let browser: Awaited<ReturnType<typeof chromium.launch>>

  beforeAll(async () => {
    const entries: Record<string, unknown> = {}
    for (const [index, id] of ids.entries()) {
      const cwd = join(dirname(socket), `session-${index}`)
      mkdirSync(cwd)
      tmux('new-session', '-d', '-s', `jitter-${index}`, '-c', cwd, 'cat')
      entries[id] = {
        session_id: id,
        tmux_socket: socket,
        tmux_session: `jitter-${index}`,
        tmux_pane: tmux(
          'display-message',
          '-p',
          '-t',
          `jitter-${index}`,
          '#{pane_id}',
        ),
        status: 'idle',
        agent_name: 'codex',
        last_user_prompt: `probe ${index}`,
        ts: Date.now(),
      }
    }
    writeFileSync(attention, JSON.stringify({ entries }))
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    tmux('kill-server')
  })

  it('samples each switch frame', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    })
    const page = await context.newPage()
    await page.goto(
      `${base}/zh/console/sessions/${ids[0]}?remote=1#pair=dev-client-token`,
    )
    await page
      .locator(`[data-session="${ids[1]}"]`)
      .waitFor({ timeout: 20_000 })
    await page.getByTestId('session-title').waitFor()
    await page.waitForTimeout(1200)
    for (const id of [ids[1], ids[0], ids[1]]) {
      await page.evaluate(() => {
        const samples: Array<Frame> = []
        ;(window as Window & { jitter?: Array<Frame> }).jitter = samples
        const start = performance.now()
        const tick = () => {
          const scroller = document.querySelector<HTMLElement>(
            '[data-testid=session-thread-scroll]',
          )
          const viewport = scroller?.getBoundingClientRect()
          const items = viewport
            ? [...document.querySelectorAll<HTMLElement>('.chat-item')]
                .map((item) => {
                  const rect = item.getBoundingClientRect()
                  return {
                    index: item.dataset.msg ?? '',
                    y: Math.round(rect.y),
                    height: Math.round(rect.height),
                  }
                })
                .filter(
                  (item) =>
                    item.y < viewport.bottom &&
                    item.y + item.height > viewport.top,
                )
            : []
          samples.push({
            id:
              document
                .querySelector('[data-testid=session-title]')
                ?.getAttribute('data-session-id') ?? '',
            items,
            scrollHeight: scroller?.scrollHeight ?? 0,
            rendered: document.querySelectorAll('.chat-item').length,
          })
          if (performance.now() - start < 1400) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await page.locator(`[data-session="${id}"]`).click()
      await page.waitForTimeout(1500)
      const samples = await page.evaluate(
        () => (window as Window & { jitter?: Array<Frame> }).jitter ?? [],
      )
      const changed = samples.filter((sample) => sample.id === id)
      expect(changed.length).toBeGreaterThan(5)
      const baseline = changed[0].items
      expect(baseline.length).toBeGreaterThan(0)
      if (id === ids[0]) {
        expect(new Set(changed.map((frame) => frame.rendered)).size).toBe(1)
        const initial = changed[0].rendered
        await page.getByTestId('session-thread-scroll').evaluate((scroller) => {
          scroller.scrollTop = 0
        })
        await expect
          .poll(() => page.locator('.chat-item').count())
          .toBeGreaterThan(initial)
        await page.waitForTimeout(250)
        const firstBatch = await page.locator('.chat-item').count()
        expect(firstBatch).toBeLessThan(initial + 8)
        await page.getByTestId('session-thread-scroll').evaluate((scroller) => {
          scroller.scrollTop = 0
        })
        await page.keyboard.press('PageUp')
        await expect
          .poll(() => page.locator('.chat-item').count())
          .toBeGreaterThan(firstBatch)
      }
      if (id === ids[1]) {
        const heights = changed.map((frame) => frame.scrollHeight)
        for (let index = 1; index < heights.length; index++)
          expect(
            heights[index],
            `session ${id} first-page backfill shrank after frame ${index - 1}`,
          ).toBeGreaterThanOrEqual(heights[index - 1] - 1)
      }
      for (const frame of changed) {
        const visible = new Map(frame.items.map((item) => [item.index, item]))
        for (const item of baseline) {
          const current = visible.get(item.index)
          if (!current) continue
          expect(
            Math.abs(current.y - item.y),
            `session ${id} message ${item.index} moved`,
          ).toBeLessThanOrEqual(1)
          expect(
            Math.abs(current.height - item.height),
            `session ${id} message ${item.index} resized`,
          ).toBeLessThanOrEqual(1)
        }
      }
    }
    await context.close()
  }, 60_000)
})
