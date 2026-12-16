// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-background.tsx
// covers: web/src/features/session-header.tsx
// covers: web/src/features/chat-turn.tsx
// covers: web/src/features/chat-scroll.ts
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Background tasks (交互调试 › 后台任务): each row says what the task is —
// the call's description or command, how long it has run, its newest output
// line — not a bare `task:<id>`; a row opens to the command, the output and
// a jump to the call. A task the host knows nothing about keeps its id.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Background tasks', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('rows describe the task; one opens to its command and output', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#background`)
    const list = page.getByTestId('background-tasks').first()
    await list.waitFor({ timeout: 20_000 })
    const rows = list.locator('[data-bg-task]')
    await expect.poll(() => rows.count()).toBe(3)
    const bash = list.locator('[data-bg-task=b7k2m9]')
    const text = (await bash.innerText()).replace(/\s+/g, ' ')
    expect(text).toContain('Run the web cdp tests')
    expect(text).toContain('Test Files 1 passed')
    expect(text).toMatch(/1m3\ds/) // ran ~95 s
    expect(text).not.toContain('task:b7k2m9')
    // only the unknown one falls back to its id
    expect(await list.locator('[data-bg-task=q93hz0]').innerText()).toContain(
      'task:q93hz0',
    )
    await bash.locator('button[aria-expanded]').click()
    await expect
      .poll(() => bash.innerText())
      .toContain('scripts/dev/web-affected-tests.sh')
    expect(await bash.getByTestId('bg-jump').count()).toBe(1)
    // the Monitor has no output yet and no call in this demo thread
    const monitor = list.locator('[data-bg-task=mon4x1]')
    await monitor.locator('button[aria-expanded]').click()
    await expect.poll(() => monitor.innerText()).toContain('还没有输出')
    // open, the long title wraps whole (it stayed cut at one line), and the
    // dot sits on its first line (an inline dot fell half a line low)
    const fit = await monitor
      .locator('button[aria-expanded]')
      .evaluate((el) => {
        const title = [...el.querySelectorAll<HTMLElement>('span')].find((s) =>
          s.textContent.includes('Watch the relay log'),
        )!
        const dot = el.querySelector('[data-led]')!.firstElementChild!
        const t = title.getBoundingClientRect()
        const d = dot.getBoundingClientRect()
        const line = parseFloat(getComputedStyle(title).lineHeight)
        return {
          whole: title.scrollWidth <= title.clientWidth,
          lines: Math.round(t.height / line),
          dotOff: Math.abs(d.top + d.height / 2 - (t.top + line / 2)),
        }
      })
    expect(fit.whole).toBe(true)
    expect(fit.lines).toBeGreaterThan(1)
    expect(fit.dotOff).toBeLessThanOrEqual(2)
    await context.close()
  })

  it('a done turn with tasks still running says so and opens them', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#background`)
    const frame = page.getByTestId('background-done-demo')
    const link = frame.getByTestId('turn-background')
    await link.waitFor({ timeout: 20_000 })
    expect(await link.innerText()).toContain('后台 3 个仍在运行')
    await expect.poll(() => frame.getAttribute('data-pinned')).toBe('true')
    // a tap: an overlay opens, the thread stays at its bottom (no 回到最新)
    await link.click()
    const popup = page.locator('[role=dialog] [data-testid=background-tasks]')
    await popup.waitFor({ timeout: 5_000 })
    expect(await popup.locator('[data-bg-task]').count()).toBe(3)
    expect(await popup.innerText()).toContain('Run the web cdp tests')
    await page.waitForTimeout(800) // past the toggle hold
    expect(await frame.getAttribute('data-pinned')).toBe('true')
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    // keyboard path, not only a tap
    await link.focus()
    await page.keyboard.press('Enter')
    await popup.waitFor({ timeout: 5_000 })
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    // mid-turn the line keeps the count, whole on a phone
    const working = page.getByTestId('background-working-demo')
    const chip = working.getByTestId('turn-background')
    expect(await chip.innerText()).toContain('后台 3 个')
    expect(await chip.innerText()).not.toContain('仍在运行')
    const box = (await chip.boundingBox())!
    const line = (await working
      .locator('[data-activity=working]')
      .boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(line.x + line.width + 0.5)
    expect(box.height).toBeLessThanOrEqual(24) // one line
    if (process.env.WEZDECK_SHOT_DIR)
      await working.screenshot({
        path: `${process.env.WEZDECK_SHOT_DIR}/background-working.png`,
      })
    await chip.focus()
    await page.keyboard.press('Enter')
    await popup.waitFor({ timeout: 5_000 })
    expect(await popup.locator('[data-bg-task]').count()).toBe(3)
    await context.close()
  })
})
