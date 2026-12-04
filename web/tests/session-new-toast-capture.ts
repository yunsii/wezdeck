import { expect } from 'vitest'
import type { Page } from '@playwright/test'

export async function confirmNewConversationToastFlow(
  page: Page,
  trigger: 'shortcut' | 'confirm' = 'confirm',
) {
  await page.evaluate(() => {
    const labels = [
      '新对话已开始',
      '已发送命令 /new',
      '这个窗格已切换会话，已跟过去',
    ]
    const samples: Array<Array<string>> = []
    // the transition status is the header's subtitle (web-ux.md §11)
    const transitionOffsets: Array<{ inHeader: boolean }> = []
    const record = () => {
      const transition = document.querySelector(
        '[data-testid="session-transition-status"]',
      )
      const header = document.querySelector('[data-testid="session-header"]')
      if (transition && header)
        transitionOffsets.push({ inHeader: header.contains(transition) })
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
          transitionOffsets: typeof transitionOffsets
          samples: typeof samples
          observer: MutationObserver
        }
      }
    ).__newToastCapture = { samples, transitionOffsets, observer }
  })
  if (trigger === 'shortcut') {
    await page.locator('#session-composer').click()
    await page.keyboard.press('Alt+KeyN')
  } else {
    await page.locator('[data-restart-confirm]').click()
  }
  await page.getByText('新对话已开始').waitFor({ timeout: 10_000 })
  expect(await page.getByText('已发送命令 /new').count()).toBe(0)
  const { samples, transitionOffsets } = await page.evaluate(() => {
    const capture = (
      window as Window & {
        __newToastCapture?: {
          transitionOffsets: Array<{ inHeader: boolean }>
          samples: Array<Array<string>>
          observer: MutationObserver
        }
      }
    ).__newToastCapture!
    capture.observer.disconnect()
    return {
      samples: capture.samples,
      transitionOffsets: capture.transitionOffsets,
    }
  })
  expect(transitionOffsets.length).toBeGreaterThan(0)
  for (const { inHeader } of transitionOffsets) expect(inHeader).toBe(true)
  expect(Math.max(...samples.map((sample) => sample.length))).toBe(1)
}
