import type { Page } from '@playwright/test'
import { expect } from 'vitest'

export async function expectComposerHeightMotion(page: Page) {
  const box = page.getByLabel('发给 Agent 的消息')
  const field = page.locator('[data-text-field]').filter({ has: box })
  const send = field.getByRole('button', { name: '发送', exact: true })
  const tools = field.getByTestId('composer-tools-button')
  await box.waitFor()

  const measureResize = async (value: string) => {
    await field.evaluate((el) => {
      const heights: Array<number> = []
      const until = performance.now() + 350
      const sample = () => {
        heights.push(el.getBoundingClientRect().height)
        if (performance.now() < until) requestAnimationFrame(sample)
      }
      el.addEventListener('input', sample, { once: true })
      Object.assign(el, { sampledHeights: heights })
    })
    await box.fill(value)
    const heights = await field.evaluate(async (el) => {
      await new Promise((resolve) => setTimeout(resolve, 375))
      return Reflect.get(el, 'sampledHeights') as Array<number>
    })
    const right = (await send.boundingBox())!
    const left = (await tools.boundingBox())!
    const shell = (await field.boundingBox())!
    expect(right.y).toBeCloseTo(left.y)
    expect(shell.y + shell.height - right.y - right.height).toBeCloseTo(6)
    return heights
  }
  const expanded = await measureResize('第一行\n第二行\n第三行')
  const collapsed = await measureResize('第一行')
  expect(expanded.at(-1)!).toBeGreaterThan(expanded[0])
  expect(collapsed.at(-1)!).toBeLessThan(collapsed[0])
  expect(new Set(expanded).size).toBeGreaterThan(2)
  expect(new Set(collapsed).size).toBeGreaterThan(2)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(new Set(await measureResize('第一行\n第二行\n第三行')).size).toBe(2)
}
