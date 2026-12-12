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
  await page.waitForTimeout(500) // the sheet's entrance glide settles
  const frames = await gitPaneFrames(page, () =>
    diff.getByRole('radio', { name: '文件' }).click(),
  )
  expectSteadySwitch(frames)
  const whole = diff.getByTestId('git-file-view')
  await whole.waitFor({ timeout: 10_000 })
  // the change at line 60 is marked and in view
  expect(
    await whole.locator('[data-line="60"][data-highlighted="true"]').count(),
  ).toBe(1)
  expect(await whole.locator('[data-line="60"][data-changed]').count()).toBe(1)
  expect(await whole.locator('[data-line]').count()).toBe(85)
  expect(await page.getByTestId('host-file-sheet').isVisible()).toBe(false)
  const back = await gitPaneFrames(page, () =>
    diff.getByRole('radio', { name: '改动' }).click(),
  )
  expect(new Set(back.map((frame) => frame.headTop)).size).toBe(1)
  expect(await whole.count()).toBe(0)
  // a commit's file: the sha · subject line sits in the sticky head, so
  // the toggle does not move when 文件 scrolls to the change or back
  await git.locator('[data-commit-expand]').first().click()
  await git.locator('[data-git-file^="commitfile:"]').first().click()
  const inCommit = git.getByTestId('git-diff')
  await inCommit.locator('[data-row=add]').first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(300)
  const commitFrames = await gitPaneFrames(page, () =>
    inCommit.getByRole('radio', { name: '文件' }).click(),
  )
  expectSteadySwitch(commitFrames)
  const commitBack = await gitPaneFrames(page, () =>
    inCommit.getByRole('radio', { name: '改动' }).click(),
  )
  expect(new Set(commitBack.map((frame) => frame.headTop)).size).toBe(1)
  await page.keyboard.press('Escape')
  await git.waitFor({ state: 'hidden', timeout: 5_000 })
}

type GitFrame = {
  skel: boolean
  file: boolean
  lines: number
  tokens: number
  diff: number
  headTop: number | null
  scroll: number | null
  /** the highlighted (first changed) line inside the pane's view */
  hitInView: boolean
}

/**
 * Every animation frame of Git 状态's diff pane while `act` runs: a
 * skeleton, the whole file's lines and colours, the hunks, the card head's
 * top and the pane's scroll — a flash or a jump shows up between frames.
 */
export async function gitPaneFrames(page: Page, act: () => Promise<void>) {
  await page.evaluate(() => {
    const w = window as unknown as { __gitFrames: Array<unknown> }
    w.__gitFrames = []
    const tick = () => {
      const pane = document.querySelector('[data-testid="git-diff"]')
      if (pane) {
        const head = pane.querySelector('[data-git-card-head]')
        const file = pane.querySelector('[data-testid="git-file-view"]')
        const scroller =
          pane.querySelector<HTMLElement>(
            '[data-overlayscrollbars-viewport]',
          ) ??
          [...pane.querySelectorAll<HTMLElement>('*')].find(
            (el) =>
              el.scrollHeight > el.clientHeight + 1 &&
              /auto|scroll/.test(getComputedStyle(el).overflowY),
          )
        const hit = pane.querySelector('[data-highlighted]')
        const view = pane.getBoundingClientRect()
        const at = hit?.getBoundingClientRect()
        w.__gitFrames.push({
          skel: Boolean(pane.querySelector('[data-skeleton-row]')),
          file: Boolean(file),
          lines: file?.querySelectorAll('[data-line]').length ?? 0,
          tokens: file?.querySelectorAll('.code-token').length ?? 0,
          diff: pane.querySelectorAll('[data-row=add]').length,
          headTop: head ? Math.round(head.getBoundingClientRect().top) : null,
          scroll: scroller ? Math.round(scroller.scrollTop) : null,
          hitInView: Boolean(
            at && at.top >= view.top && at.bottom <= view.bottom,
          ),
        })
      }
      if (w.__gitFrames.length < 90) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await act()
  await page.waitForTimeout(1600)
  return page.evaluate(
    () => (window as unknown as { __gitFrames: Array<GitFrame> }).__gitFrames,
  )
}

/**
 * A switch to 文件 without a flash: no frame with neither the hunks nor the
 * file, the file's first frame already scrolled to the change and coloured,
 * and the head never moving.
 */
function expectSteadySwitch(frames: Array<GitFrame>) {
  const all = foldFrames(frames)
  expect(
    frames.filter((frame) => !frame.file && !frame.diff),
    all,
  ).toEqual([])
  const first = frames.find((frame) => frame.file)
  expect(first?.hitInView, all).toBe(true)
  expect(first?.tokens, all).toBeGreaterThan(0)
  expect(new Set(frames.map((frame) => frame.headTop)).size, all).toBe(1)
}

/** consecutive equal frames folded: `n×{…}` */
function foldFrames(frames: Array<GitFrame>) {
  const out: Array<string> = []
  let last = ''
  let n = 0
  for (const frame of frames) {
    const key = JSON.stringify(frame)
    if (key === last) n++
    else {
      if (last) out.push(`${n}× ${last}`)
      last = key
      n = 1
    }
  }
  if (last) out.push(`${n}× ${last}`)
  return out.join('\n')
}
