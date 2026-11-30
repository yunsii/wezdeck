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
  for (const row of rows) {
    expect(
      await row.evaluate((element) => {
        const style = getComputedStyle(element)
        return [style.borderTopWidth, style.borderBottomWidth]
      }),
    ).toEqual(['0px', '0px'])
  }
  const restart = await rows[2].boundingBox()
  const switchRow = await rows[3].boundingBox()
  expect(restart && switchRow).toBeTruthy()
  expect(Math.abs(switchRow!.x - restart!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(switchRow!.width - restart!.width)).toBeLessThanOrEqual(1)
  expect(
    await rows[3].evaluate(
      (element) => getComputedStyle(element).borderTopWidth,
    ),
  ).toBe('0px')
}

export async function assertInterruptRowWidth(page: Page) {
  const interrupt = page.getByRole('button', { name: '中断', exact: true })
  const switchRow = page.getByRole('button', { name: '切换会话' })
  const interruptBox = await interrupt.boundingBox()
  const switchBox = await switchRow.boundingBox()
  expect(interruptBox && switchBox).toBeTruthy()
  expect(Math.abs(interruptBox!.x - switchBox!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(interruptBox!.width - switchBox!.width)).toBeLessThanOrEqual(
    1,
  )
  expect(
    await interrupt.evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.borderTopWidth, style.borderBottomWidth]
    }),
  ).toEqual(['0px', '0px'])
}
