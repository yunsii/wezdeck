// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-markdown.tsx web/src/styles/chat.css
import { chromium, devices } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('caps Markdown reading text at 76ch without growing across ultrawide panes', async () => {
  const browser = await chromium.launch()
  const errors: Array<string> = []
  try {
    const widths: Array<number> = []
    for (const viewport of [1440, 1920, 2560]) {
      const page = await browser.newPage({
        viewport: { width: viewport, height: 900 },
      })
      page.on('pageerror', (error) => errors.push(String(error)))
      await page.goto(`${base}/zh/console/me/interactions#long-reply-land`)
      await page.getByTestId('interaction-detail').waitFor()
      const metrics = await page.evaluate(() => {
        const root = document.querySelector(
          '[data-testid=landing-done-demo] .message-agent .markdown-prose',
        )!
        const paragraph = root.querySelector('p')!
        const agent = root.closest('.message-agent')!
        return {
          maxWidth: getComputedStyle(paragraph).maxWidth,
          textWidth: paragraph.getBoundingClientRect().width,
          agentWidth: agent.getBoundingClientRect().width,
          pageWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        }
      })
      expect(Number.parseFloat(metrics.maxWidth)).toBeGreaterThan(600)
      expect(Number.parseFloat(metrics.maxWidth)).toBeLessThan(800)
      expect(metrics.textWidth).toBeCloseTo(
        Number.parseFloat(metrics.maxWidth),
        0,
      )
      expect(metrics.textWidth).toBeLessThan(metrics.agentWidth)
      expect(metrics.pageWidth).toBeLessThanOrEqual(metrics.viewportWidth)
      widths.push(metrics.textWidth)
      await page.close()
    }
    expect(widths[1]).toBeCloseTo(widths[0], 0)
    expect(widths[2]).toBeCloseTo(widths[0], 0)
    expect(errors).toEqual([])
  } finally {
    await browser.close()
  }
})

it('keeps Markdown text within a phone message bubble', async () => {
  const browser = await chromium.launch()
  const errors: Array<string> = []
  try {
    const page = await browser.newPage(devices['Pixel 7'])
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${base}/zh/console/me/interactions#long-reply-land`)
    await page.getByTestId('interaction-detail').waitFor()
    const fits = await page.evaluate(() => {
      const root = document.querySelector(
        '[data-testid=landing-done-demo] .message-agent .markdown-prose',
      )!
      const paragraph = root.querySelector('p')!
      const agent = root.closest('.message-agent')!
      return (
        paragraph.getBoundingClientRect().width <=
          agent.getBoundingClientRect().width &&
        document.documentElement.scrollWidth <= window.innerWidth
      )
    })
    expect(fits).toBe(true)
    expect(errors).toEqual([])
    await page.close()
  } finally {
    await browser.close()
  }
})
