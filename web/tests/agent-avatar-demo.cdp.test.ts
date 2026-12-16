// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-row.tsx web/src/features/console-interactions-avatar.tsx
// covers: web/src/features/console-interactions-chrome.tsx
// covers: web/src/features/console-interactions-session-rows.tsx web/src/features/session-list-item.tsx web/src/features/session-chat-row.tsx web/src/features/session-activity-line.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

// the list-row demos of 交互调试: avatar badges, then every session row state
describe('Agent avatar and session row demos', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it.each([390, 1280])(
    'opens by keyboard and compares real avatars at width %i',
    async (width) => {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        locale: 'zh-CN',
      })
      try {
        const page = await context.newPage()
        if (width === 390) await page.emulateMedia({ colorScheme: 'dark' })
        await page.goto(`${base}/zh/console/me/interactions`, {
          waitUntil: 'domcontentloaded',
          timeout: 12_000,
        })
        const trigger = page.locator('button[data-interaction="agent-avatar"]')
        await trigger.waitFor({ timeout: 12_000 })
        await expect
          .poll(
            async () => {
              await trigger.focus()
              await page.keyboard.press('Enter')
              return page.url().endsWith('#agent-avatar')
            },
            { timeout: 12_000 },
          )
          .toBe(true)

        const demo = page.getByTestId('agent-avatar-demo')
        await demo.waitFor({ timeout: 8_000 })
        expect(await demo.locator('tbody tr').count()).toBe(3)
        for (const size of [48, 40, 24]) {
          const row = demo.locator(`tr[data-avatar-size="${size}"]`)
          const sizes = await row
            .locator('td [data-testid="agent-avatar"]')
            .evaluateAll((avatars) =>
              avatars.map((avatar) => avatar.getBoundingClientRect().width),
            )
          expect(sizes).toEqual([size, size, size, size])
          expect(
            await row
              .locator('[data-avatar-variant="combined"] [data-corner-badge]')
              .count(),
          ).toBe(3)
        }
        expect(
          await demo.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        ).toBeLessThanOrEqual(1)

        // 会话行状态: the real row in each state, inert, inside a repo section
        await page.goto(`${base}/zh/console/me/interactions#session-row-states`)
        const rows = page.getByTestId('session-row-states')
        await rows.waitFor({ timeout: 8_000 })
        const tone = (state: string) =>
          rows
            .locator(`[data-row-state="${state}"] [data-testid=chat-preview]`)
            .first()
            .getAttribute('data-tone')
        expect(await rows.locator('[data-row-state]').count()).toBe(14)
        expect(await tone('running')).toBe('running')
        expect(await tone('waiting-permission')).toBe('waiting')
        expect(await tone('done-unread')).toBe('done')
        expect(await tone('failed')).toBe('error')
        expect(await tone('monitor')).toBe('running')
        if (process.env.WEZDECK_SHOT_DIR)
          await rows.screenshot({
            path: `${process.env.WEZDECK_SHOT_DIR}/row-states-${width}.png`,
          })
        expect(
          await rows
            .locator('[data-row-state=handled] li[data-handled]')
            .count(),
        ).toBe(1)
        expect(
          await rows
            .locator('[data-row-state=selected] [data-selected]')
            .count(),
        ).toBe(1)
        expect(
          await rows.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1)
        // 进行中 progress: the newest step rolls in, the row keeps its size
        const progress = rows.locator(
          '[data-row-state=running-progress] [data-testid=chat-preview]',
        )
        const box = async () => {
          const rect = await progress.boundingBox()
          return [Math.round(rect?.width ?? 0), Math.round(rect?.height ?? 0)]
        }
        const first = await progress.innerText()
        const size = await box()
        expect(size[0]).toBeGreaterThan(100)
        expect(size[1]).toBe(20)
        // every frame of a roll: the incoming line only moves up, a line
        // below the outgoing one, and lands flush (no overlap, no step back)
        const frames = await progress.evaluate(
          (el) =>
            new Promise<Array<[string, number, number]>>((resolve) => {
              const seen: Array<[string, number, number]> = []
              const end = performance.now() + 4_500
              const tick = () => {
                const origin = el.getBoundingClientRect().top
                const incoming = el.querySelector('[data-line=in]')
                const outgoing = el.querySelector('[data-line=out]')
                if (incoming) {
                  const top = incoming.getBoundingClientRect().top
                  const gap = outgoing
                    ? top - outgoing.getBoundingClientRect().top
                    : 20
                  seen.push([incoming.textContent, top - origin, gap])
                }
                if (performance.now() < end) requestAnimationFrame(tick)
                else resolve(seen)
              }
              requestAnimationFrame(tick)
            }),
        )
        expect(new Set(frames.map(([line]) => line)).size).toBeGreaterThan(1)
        for (const [, , gap] of frames)
          expect(Math.abs(gap - 20)).toBeLessThan(0.5)
        for (let i = 1; i < frames.length; i++)
          if (frames[i][0] === frames[i - 1][0])
            expect(frames[i][1]).toBeLessThanOrEqual(frames[i - 1][1] + 0.01)
        expect(Math.abs(frames.at(-1)?.[1] ?? 1)).toBeLessThan(0.5)
        expect(await progress.innerText()).not.toBe(first)
        expect(await box()).toEqual(size)
        // a sample row does not open anything
        await rows.locator('[data-row-state=running] [data-session]').click()
        expect(page.url()).toContain('#session-row-states')
      } finally {
        await context.close()
      }
    },
    45_000,
  )
})
