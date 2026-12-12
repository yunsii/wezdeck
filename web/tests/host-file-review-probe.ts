// The review and Git 状态 steps of host-file-viewer.cdp.test.ts, on its
// session fixture (a checkout with sample.ts changed).
import type { Locator, Page } from '@playwright/test'
import { expect } from 'vitest'

// A review comment on line 3 of the open code file waits in the sheet's
// tray (code-review.tsx).
export async function commentOnLine(sheet: Locator, codeView: Locator) {
  await codeView.locator('[data-line="3"]').click()
  await codeView.locator('[data-review-write]').click()
  await codeView.getByRole('textbox').fill('模板字符串换成拼接')
  await codeView.locator('[data-review-add]').click()
  await codeView.locator('[data-review-comment]').waitFor()
  await expect
    .poll(() => sheet.getByTestId('review-tray').innerText())
    .toContain('1 条评论')
}

// Still waiting above the composer once the sheet closed: 发到会话 adds it
// to the draft and empties the tray.
export async function sendReviewFromPage(page: Page) {
  // still waiting above the composer: 发到会话 adds it to the draft
  const tray = page.getByTestId('review-tray')
  await tray.locator('[data-review-send]').click()
  await expect
    .poll(() => page.locator('#session-composer').inputValue())
    .toContain('sample.ts:3')
  expect(await page.locator('#session-composer').inputValue()).toContain(
    '模板字符串换成拼接',
  )
  expect(await tray.count()).toBe(0)
}

// Git 状态's 改动 / 文件 switch: the whole file in the same pane — no other
// sheet — its added line tinted and the first change marked; back to the
// hunks, then Esc closes the git sheet.
export async function openFileFromGit(page: Page) {
  await page.getByTestId('git-status-button').click()
  const git = page.getByTestId('git-sheet')
  const diff = git.getByTestId('git-diff')
  await diff.waitFor({ timeout: 15_000 })
  await diff.getByRole('radio', { name: '文件' }).click()
  const whole = diff.getByTestId('git-file-view')
  await whole.waitFor({ timeout: 10_000 })
  // the base had no final newline: git counts line 4's `}` as changed
  expect(
    await whole.locator('[data-line="4"][data-highlighted="true"]').count(),
  ).toBe(1)
  expect(await whole.locator('[data-line="5"][data-changed]').count()).toBe(1)
  expect(await whole.locator('[data-line]').count()).toBe(5)
  expect(await page.getByTestId('host-file-sheet').isVisible()).toBe(false)
  await diff.getByRole('radio', { name: '改动' }).click()
  await diff.locator('[data-row=add]').first().waitFor({ timeout: 5_000 })
  expect(await whole.count()).toBe(0)
  await page.keyboard.press('Escape')
  await git.waitFor({ state: 'hidden', timeout: 5_000 })
}
