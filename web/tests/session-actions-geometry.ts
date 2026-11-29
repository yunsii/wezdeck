import { expect } from 'vitest'
import type { Page } from '@playwright/test'

export async function assertCompactSessionActions(page: Page) {
  await page.waitForTimeout(350)
  const actions = page.getByTestId('session-restart')
  const rows = [
    actions.locator('[data-restart=new]'),
    actions.locator('[data-restart=fresh]'),
    actions.locator('[data-restart=resume]'),
    page.getByRole('button', { name: '切换会话' }),
    page.getByRole('button', { name: '终端按键' }),
    page.getByRole('button', { name: '切换 Agent' }),
  ]
  for (let i = 1; i < rows.length; i++) {
    const previous = await rows[i - 1].boundingBox()
    const next = await rows[i].boundingBox()
    expect(previous && next).toBeTruthy()
    const gap = Math.abs(next!.y - (previous!.y + previous!.height))
    expect(gap, `gap after row ${i}`).toBeLessThanOrEqual(2)
  }
}
