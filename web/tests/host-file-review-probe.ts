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

// Git 状态's 查看文件 opens the file viewer above it — even though the viewer
// was opened (mounted) before the git sheet — at the first change; Esc
// closes the viewer, then the git sheet.
export async function openFileFromGit(page: Page) {
  await page.getByTestId('git-status-button').click()
  const git = page.getByTestId('git-sheet')
  const diff = git.getByTestId('git-diff')
  await diff.waitFor({ timeout: 15_000 })
  await diff.locator('[data-git-open-file]').click()
  const viewer = page.getByTestId('host-file-sheet')
  const code = viewer.getByTestId('host-file-code')
  await code.waitFor({ timeout: 10_000 })
  expect(
    // the base had no final newline: git counts line 4's `}` as changed
    await code.locator('[data-line="4"][data-highlighted="true"]').count(),
  ).toBe(1)
  const onTop = await page.evaluate(() =>
    Boolean(
      document
        .elementFromPoint(innerWidth / 2, innerHeight / 2)
        ?.closest('[data-testid="host-file-sheet"]'),
    ),
  )
  expect(onTop).toBe(true)
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'hidden', timeout: 5_000 })
  // only the top sheet: Git 状态 stays under it, and goes on Esc
  expect(await git.isVisible()).toBe(true)
  await page.keyboard.press('Escape')
  await git.waitFor({ state: 'hidden', timeout: 5_000 })
}
