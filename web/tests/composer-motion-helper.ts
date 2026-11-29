import type { Page } from '@playwright/test'
import { expect } from 'vitest'

export async function expectComposerHeightMotion(page: Page) {
  const box = page.getByLabel('发给 Agent 的消息')
  const field = page.locator('[data-text-field]').filter({ has: box })
  const send = field.locator('button[aria-keyshortcuts]')
  const tools = field.getByTestId('composer-tools-button')
  await box.waitFor()

  const measureResize = async (value: string) => {
    await field.evaluate((el) => {
      const frames: Array<{ height: number; textFits: boolean }> = []
      const textarea = el.querySelector('textarea')!
      const measure = () => {
        const shell = el.getBoundingClientRect()
        const text = textarea.getBoundingClientRect()
        frames.push({
          height: shell.height,
          textFits:
            text.top >= shell.top - 0.5 && text.bottom <= shell.bottom + 0.5,
        })
      }
      measure()
      el.addEventListener(
        'input',
        () => {
          const until = performance.now() + 350
          const sample = () => {
            measure()
            if (performance.now() < until) requestAnimationFrame(sample)
          }
          sample()
        },
        { once: true },
      )
      Object.assign(el, { sampledFrames: frames })
    })
    await box.fill(value)
    const frames = await field.evaluate(async (el) => {
      await new Promise((resolve) => setTimeout(resolve, 375))
      return Reflect.get(el, 'sampledFrames') as Array<{
        height: number
        textFits: boolean
      }>
    })
    const right = (await send.boundingBox())!
    const left = (await tools.boundingBox())!
    const shell = (await field.boundingBox())!
    expect(right.y).toBeCloseTo(left.y)
    expect(shell.y + shell.height - right.y - right.height).toBeCloseTo(4)
    expect(frames.every((frame) => frame.textFits)).toBe(true)
    return frames.map((frame) => frame.height)
  }
  const expanded = await measureResize('第一行\n第二行\n第三行')
  const collapsed = await measureResize('第一行')
  expect(expanded.at(-1)!).toBeGreaterThan(expanded[0])
  expect(collapsed.at(-1)!).toBeLessThan(collapsed[0])
  expect(collapsed.at(-1)).toBe(48)
  expect(new Set(expanded).size).toBe(2)
  expect(new Set(collapsed).size).toBeGreaterThan(2)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await measureResize('第一行\n第二行\n第三行')
  expect(new Set(await measureResize('第一行')).size).toBe(2)
}
