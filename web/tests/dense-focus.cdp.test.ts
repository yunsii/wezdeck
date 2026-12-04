// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/styles/base.css web/src/features/session-new-composer.tsx
import { chromium } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'

it('uses the deck running color for dense focus and the text caret', async () => {
  const browser = await chromium.launch()
  try {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext()
      await context.addInitScript((mode) => {
        localStorage.setItem('wezdeck-theme', mode)
      }, theme)
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/sessions/new?remote=1#pair=${token}`)
      const input = page.getByPlaceholder('要它做什么？')
      await input.waitFor()
      await input.focus()
      const field = input.locator('..')
      const accent =
        theme === 'light' ? 'rgb(31, 127, 230)' : 'rgb(59, 140, 255)'
      await expect
        .poll(() =>
          field.evaluate((el) => {
            const probe = document.createElement('span')
            probe.style.color = 'var(--brand-running)'
            el.append(probe)
            const running = getComputedStyle(probe).color
            probe.remove()
            const style = getComputedStyle(el)
            const caret = getComputedStyle(
              el.querySelector('textarea')!,
            ).caretColor
            return {
              accent: running,
              outline: style.outlineColor,
              shadow: style.boxShadow,
              caret,
            }
          }),
        )
        .toMatchObject({ accent, outline: accent, caret: accent })
      const shadow = await field.evaluate(
        (el) => getComputedStyle(el).boxShadow,
      )
      expect(shadow).not.toBe('none')
      await context.close()
    }
  } finally {
    await browser.close()
  }
})
