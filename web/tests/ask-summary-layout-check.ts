import type { Page } from '@playwright/test'
import { expect } from 'vitest'

import { hydrated } from './hydrated'

/**
 * Agy ask_question has no short `header`, so the summary renders the full
 * question sentence alongside a full-sentence option label. On a phone width
 * (390 px), each summary row must stack question over answer at full width
 * instead of squeezing the answer into a 1-char-wide side column.
 */
export async function checkAgyAskSummaryOnPhone(page: Page, base: string) {
  await page.goto(`${base}/zh/console/me/interactions#agy-ask`)
  const detail = page.getByTestId('interaction-detail')
  await expect
    .poll(() => detail.getAttribute('data-interaction'))
    .toBe('agy-ask')
  const card = detail.getByTestId('session-ask')
  await card.waitFor({ timeout: 20_000 })
  await hydrated(page)

  await card.getByRole('button', { name: /1\.\s*权限审批卡片/ }).click()
  await card.getByText('需要顺带同步哪些验证？').waitFor()
  await card.getByRole('button', { name: /2\.\s*Web 单元测试/ }).click()
  await card.getByTestId('ask-submit').click()
  const summary = card.getByTestId('ask-summary')
  await summary.waitFor()

  const metrics = await card.evaluate((root) => {
    const rows = Array.from(
      root.querySelectorAll<HTMLButtonElement>(
        '[data-testid=ask-summary] button',
      ),
    ).map((btn) => {
      const spans = Array.from(btn.querySelectorAll<HTMLElement>('span'))
      const rowRect = btn.getBoundingClientRect()
      const qRect = spans.at(0)?.getBoundingClientRect()
      const aRect = spans.at(1)?.getBoundingClientRect()
      return {
        rowW: rowRect.width,
        rowH: rowRect.height,
        qW: qRect?.width ?? 0,
        qBottom: qRect?.bottom ?? 0,
        aW: aRect?.width ?? 0,
        aTop: aRect?.top ?? 0,
        aH: aRect?.height ?? 0,
      }
    })
    return {
      overflowX: root.scrollWidth - root.clientWidth,
      rows,
    }
  })

  expect(metrics.overflowX).toBeLessThanOrEqual(1)
  expect(metrics.rows.length).toBe(2)
  for (const row of metrics.rows) {
    expect(row.aW).toBeGreaterThanOrEqual(row.rowW * 0.85)
    expect(row.qW).toBeGreaterThanOrEqual(row.rowW * 0.85)
    expect(row.aTop).toBeGreaterThanOrEqual(row.qBottom - 1)
    expect(row.rowH).toBeLessThan(180)
  }
}
