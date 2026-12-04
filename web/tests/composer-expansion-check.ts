import type { Page } from '@playwright/test'
import { expect } from 'vitest'
import { hydrated } from './hydrated'

export async function expandedComposer(page: Page, url: string) {
  await page.goto(url)
  await hydrated(page)
  const box = page.getByLabel('发给 Agent 的消息')
  const expand = page.getByRole('button', { name: '展开编辑器' })
  const send = page.getByRole('button', { name: '发送', exact: true })
  await box.fill('短消息')
  await expect.poll(() => expand.count()).toBe(0)
  // two lines fit beside Send: no expand button, no room below the text
  await box.fill('这是一段测试两行布局的草稿\n第二行')
  await page.waitForTimeout(300)
  expect(await expand.count()).toBe(0)
  const fieldHeight = () =>
    box.evaluate((el) =>
      Math.round(
        el.closest('[data-text-field]')!.getBoundingClientRect().height,
      ),
    )
  await expect.poll(fieldHeight).toBe(72)
  const draft =
    '这是一段测试三行布局的草稿\n第二行也要贴着输入框上沿排布\n第三行'
  await box.fill(draft)
  await expect.poll(() => expand.count()).toBe(1)
  const layout = () =>
    box.evaluate((el) => {
      const field = el.closest('[data-text-field]')!
      const shell = field.getBoundingClientRect()
      const input = el.getBoundingClientRect()
      const buttons = field.querySelectorAll('button')
      const expand = buttons[buttons.length - 2].getBoundingClientRect()
      const send = buttons[buttons.length - 1].getBoundingClientRect()
      return {
        height: Math.round(shell.height),
        top: Math.round(input.y - shell.y),
        expandTop: Math.round(expand.y - shell.y),
        buttonGap: Math.round(send.y - expand.bottom),
      }
    })
  await expect
    .poll(layout)
    .toEqual({ height: 96, top: 4, expandTop: 20, buttonGap: 8 })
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
  await page.goBack()
  await editor.waitFor({ state: 'detached' })
  expect(new URL(page.url()).pathname).toBe(new URL(url).pathname)
  expect(await box.inputValue()).toBe(draft)
  await expand.click()
  await editor.waitFor()
  await page.keyboard.insertText('替换')
  const edited = await box.inputValue()
  expect(edited).not.toBe(draft)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  expect(await box.inputValue()).toBe(draft)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  expect(await box.inputValue()).toBe(edited)
  await page.getByRole('button', { name: '收起编辑器' }).click()
  await editor.waitFor({ state: 'detached' })
  expect(await box.inputValue()).toBe(edited)
  await expand.click()
  await box.press('Escape')
  await editor.waitFor({ state: 'detached' })
  await expand.click()
  await send.click()
  await editor.waitFor({ state: 'detached' })
  await expect.poll(() => box.inputValue()).toBe('')
}

export async function assertTouchPhoneEnter(page: Page, url: string) {
  await page.goto(url)
  await hydrated(page)
  const box = page.getByLabel('发给 Agent 的消息')
  await box.waitFor({ timeout: 15_000 })
  await box.click()
  await box.pressSequentially('甲')
  await page.keyboard.press('Enter')
  await box.pressSequentially('乙')
  expect(await box.inputValue()).toBe('甲\n乙')
  expect(await box.getAttribute('enterkeyhint')).toBe('enter')
}
