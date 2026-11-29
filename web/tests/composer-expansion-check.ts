import type { Page } from '@playwright/test'
import { expect } from 'vitest'

export async function expandedComposer(page: Page, url: string) {
  await page.goto(url)
  const box = page.getByLabel('发给 Agent 的消息')
  const expand = page.getByRole('button', { name: '展开编辑器' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  await box.fill('短消息')
  await expect.poll(() => expand.count()).toBe(0)
  const draft = '这是一段测试自动换行的中文草稿'.repeat(4)
  await box.fill(draft)
  await expect.poll(() => expand.count()).toBe(1)
  const textWidth = () =>
    box.evaluate((el) => {
      const style = getComputedStyle(el)
      return (
        el.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight)
      )
    })
  const compactWidth = await textWidth()
  expect((await expand.boundingBox())!.y).toBeLessThan(
    (await send.boundingBox())!.y,
  )
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 6))
  await expand.click()
  const editor = page.locator('[data-composer-expanded]')
  await editor.waitFor()
  expect((await editor.boundingBox())?.y).toBe(0)
  expect(await textWidth()).toBeGreaterThan(compactWidth)
  expect(await box.inputValue()).toBe(draft)
  expect(
    await box.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
    ]),
  ).toEqual([2, 6])
  await page.keyboard.insertText('替换')
  const edited = await box.inputValue()
  expect(edited).not.toBe(draft)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  expect(await box.inputValue()).toBe(draft)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  expect(await box.inputValue()).toBe(edited)
  await box.press('Escape')
  await editor.waitFor({ state: 'detached' })
  expect(await box.inputValue()).toBe(edited)
  await expand.click()
  await send.click()
  await editor.waitFor({ state: 'detached' })
  await expect.poll(() => box.inputValue()).toBe('')
}

export async function assertTouchPhoneEnter(page: Page, url: string) {
  await page.goto(url)
  const box = page.getByLabel('发给 Agent 的消息')
  await box.waitFor({ timeout: 15_000 })
  await box.click()
  await box.pressSequentially('甲')
  await page.keyboard.press('Enter')
  await box.pressSequentially('乙')
  expect(await box.inputValue()).toBe('甲\n乙')
  expect(await box.getAttribute('enterkeyhint')).toBe('enter')
}
