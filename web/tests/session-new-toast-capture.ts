import { expect } from 'vitest'
import type { Page } from '@playwright/test'

export async function confirmNewConversationToastFlow(page: Page) {
  await page.evaluate(() => {
    const labels = [
      '正在当前 agent 中开始新对话',
      '新对话已开始',
      '已发送命令 /new',
      '这个窗格已切换会话，已跟过去',
    ]
    const samples: Array<Array<string>> = []
    const record = () => {
      const active = [...document.querySelectorAll('[data-sonner-toast]')]
        .map((node) => node.textContent)
        .filter((text) => labels.some((label) => text.includes(label)))
      samples.push(active)
    }
    const observer = new MutationObserver(record)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    record()
    ;(
      window as Window & {
        __newToastCapture?: {
          samples: typeof samples
          observer: MutationObserver
        }
      }
    ).__newToastCapture = { samples, observer }
  })
  await page.locator('[data-restart-confirm]').click()
  await page.getByText('新对话已开始').waitFor({ timeout: 10_000 })
  expect(await page.getByText('已发送命令 /new').count()).toBe(0)
  const samples = await page.evaluate(() => {
    const capture = (
      window as Window & {
        __newToastCapture?: {
          samples: Array<Array<string>>
          observer: MutationObserver
        }
      }
    ).__newToastCapture!
    capture.observer.disconnect()
    return capture.samples
  })
  expect(
    samples.some((sample) =>
      sample.some((text) => text.includes('正在当前 agent 中开始新对话')),
    ),
  ).toBe(true)
  expect(Math.max(...samples.map((sample) => sample.length))).toBe(1)
}
