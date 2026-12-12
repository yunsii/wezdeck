// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-git.tsx
// covers: web/src/components/deck/session-tags.tsx
// covers: web/src/features/session-git-diff.tsx
// covers: web/src/features/session-git-commit.tsx
// covers: web/src/components/ui/sheet.tsx
// covers: web/src/features/code-lines.tsx web/src/features/code-review.tsx
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { hydrated } from './hydrated'

// The git tag opened (交互调试 › git 状态面板, sample data): a full-window dialog from
// the right edge — one sentence says what the counts mean, then files by
// state (each opens its diff) and the commit lists.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

/**
 * Taps the git tag until the dialog shows. The demo page hydrates
 * single-column (phone first) and then, when wide, puts the list beside the
 * detail — remounting the demo, which drops a tap that landed in between
 * (traced 2026-12-10: the detail section replaced ~80 ms after hydration).
 */
async function openGit(page: Page) {
  const tag = page.getByTestId('git-status-button')
  const sheet = page.getByTestId('git-sheet')
  await expect
    .poll(
      async () => {
        if (!(await sheet.isVisible())) await tag.click()
        return sheet.isVisible()
      },
      { timeout: 10_000 },
    )
    .toBe(true)
  return sheet
}

let browser: Browser
beforeAll(async () => {
  browser = await chromium.launch()
})
afterAll(async () => {
  await browser.close()
})

describe('Git status panel', () => {
  it('explains the counts and lists files and commits', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#git-status`)
    // nothing to commit reads as a word, not a lone ✓
    expect(
      (await page.getByTestId('git-clean-tags').innerText()).replace(
        /\s+/g,
        ' ',
      ),
    ).toContain('已同步 无改动')
    // the header's tag is a button: it opens the sheet
    const tag = page.getByTestId('git-status-button')
    await tag.waitFor({ timeout: 20_000 })
    // a click before React owns the page opens nothing
    await hydrated(page)
    expect(await tag.innerText()).toBe('+1 ~2 ?3 ↑2 ↓1')
    const sheet = await openGit(page)
    // a phone: the dialog takes the whole screen
    await expect
      .poll(async () => {
        const box = await sheet.boundingBox()
        return box && [box.x, box.width, box.height].map(Math.round)
      })
      .toEqual([0, 390, 844])
    const detail = page.getByTestId('git-detail')
    await detail.waitFor({ timeout: 20_000 })
    // a full-window page: × only at the top, and a long pull down from the
    // header leaves it open (no swipe-to-dismiss)
    const back = sheet.getByRole('button', { name: '返回' })
    const close = sheet.getByRole('button', { name: '关闭' })
    expect(await close.count()).toBe(1)
    expect(await back.count()).toBe(0)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 195, y: 40 }],
    })
    for (let step = 1; step <= 10; step++)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 195, y: 40 + 40 * step }],
      })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    await page.waitForTimeout(600)
    expect(await sheet.isVisible()).toBe(true)
    const text = (await detail.innerText()).replace(/\s+/g, ' ')
    expect(text).toContain('master → origin/master')
    expect(text).toContain('已暂存 1 个，已修改 2 个，未跟踪 3 个')
    expect(text).toContain('有 2 个提交待推送，1 个待拉取')
    // one list: the files by state, each state a folder tree, then commits
    for (const [group, n] of [
      ['staged', 1],
      ['modified', 2],
      ['untracked', 3],
    ] as const)
      expect(
        await detail
          .locator(`[data-git-group=${group}] [data-git-file]`)
          .count(),
        group,
      ).toBe(n)
    expect(text).toContain('已修改 · 2')
    const order = await detail
      .locator('[data-git-group], [data-git-commits]')
      .evaluateAll((els) =>
        els.map(
          (el) =>
            el.getAttribute('data-git-group') ??
            el.getAttribute('data-git-commits'),
        ),
      )
    expect(order).toEqual([
      'staged',
      'modified',
      'untracked',
      'ahead',
      'behind',
      'recent',
    ])
    expect(text).toContain('未推送 · 2')
    expect(text).toContain('未拉取 · 1')
    expect(text).toContain('最近提交 · 3')
    // a single-folder chain is one row; a file row names the file only
    const dir = detail.locator('[data-git-dir="staged:web/src/features"]')
    expect(await dir.innerText()).toBe('web/src/features')
    const leaf = detail.locator(
      '[data-git-file="staged:web/src/features/session-git.tsx"]',
    )
    expect((await leaf.innerText()).replace(/\s+/g, ' ')).toContain(
      'A session-git.tsx',
    )
    // a folder folds and unfolds
    const native = detail.locator(
      '[data-git-dir="modified:native/wezdeck-host"]',
    )
    const goFile = detail.locator(
      '[data-git-file="modified:native/wezdeck-host/session_git.go"]',
    )
    await native.click()
    expect(await native.getAttribute('aria-expanded')).toBe('false')
    expect(await goFile.count()).toBe(0)
    await native.click()
    expect(await goFile.count()).toBe(1)
    // a file opens its diff as the next step; Esc steps back, not out
    await detail
      .locator('[data-git-file="modified:native/wezdeck-host/session_git.go"]')
      .click()
    const diff = page.getByTestId('git-diff')
    await diff.waitFor({ timeout: 5_000 })
    expect(await sheet.innerText()).toContain('session_git.go')
    expect(await diff.locator('[data-row=add]').count()).toBe(3)
    expect(await diff.locator('[data-row=del]').count()).toBe(2)
    expect(await diff.innerText()).toContain('checkoutStatus(cwd)')
    // a step: ‹ only
    expect(await back.count()).toBe(1)
    expect(await close.count()).toBe(0)
    await page.keyboard.press('Escape')
    await detail.waitFor({ timeout: 5_000 })
    expect(await sheet.isVisible()).toBe(true)
    expect(await diff.count()).toBe(0)
    // the subject wraps whole (no ellipsis); the body waits in the commit
    const first = detail.locator(
      '[data-git-commits=ahead] [data-commit="2f44707"]',
    )
    expect(await first.innerText()).toContain('整段对话平滑长高')
    expect(await first.innerText()).not.toContain('逐帧测得')
    // a commit opens as the next step: its message, then its files as a
    // tree — no hunks until one file is picked
    await first.locator('[data-git-pick]').click()
    const commit = page.getByTestId('git-commit')
    await commit.waitFor({ timeout: 5_000 })
    expect(await sheet.innerText()).toContain('提交 2f44707')
    await expect.poll(() => commit.innerText()).toContain('逐帧测得')
    expect(
      await commit.locator('[data-git-file^="commitfile:2f44707:"]').count(),
    ).toBe(3)
    expect(await commit.locator('[data-row]').count()).toBe(0)
    // a file there opens one step deeper; Esc steps back to the commit,
    // then to the list
    await commit
      .locator(
        '[data-git-file="commitfile:2f44707:web/public/thread-demo.png"]',
      )
      .click()
    const one = page.getByTestId('git-diff')
    await one.waitFor({ timeout: 5_000 })
    expect(await one.innerText()).toContain('二进制或特殊文件')
    expect(await commit.count()).toBe(0)
    await page.keyboard.press('Escape')
    await commit.waitFor({ timeout: 5_000 })
    await page.keyboard.press('Escape')
    await detail.waitFor({ timeout: 5_000 })
    // GitLens-style: the chevron unfolds the commit's files as a tree, a
    // file opens its own diff in that commit
    await detail.locator('[data-commit-expand="2f44707"]').first().click()
    const ease = detail
      .locator(
        '[data-git-file="commitfile:2f44707:web/src/features/chat-ease.ts"]',
      )
      .first()
    await ease.waitFor({ timeout: 5_000 })
    expect(
      await detail.locator('[data-git-dir="commit:2f44707:web"]').count(),
    ).toBeGreaterThan(0)
    await ease.click()
    const fileDiff = page.getByTestId('git-diff')
    await fileDiff.waitFor({ timeout: 5_000 })
    expect(await sheet.innerText()).toContain('chat-ease.ts')
    expect(await fileDiff.locator('[data-row=add]').count()).toBe(2)
    expect(await fileDiff.innerText()).toContain('2f44707')
    await page.keyboard.press('Escape')
    await detail.waitFor({ timeout: 5_000 })
    // the commit stays unfolded after the step
    expect(await ease.isVisible()).toBe(true)
    await page.keyboard.press('Escape')
    await page.getByTestId('git-sheet').waitFor({ state: 'hidden' })
    await context.close()
  })
})

describe('Git status panel, wide', () => {
  it('wide: the list beside the picked diff, ↓ moves', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#git-status`)
    const tag = page.getByTestId('git-status-button')
    await tag.waitFor({ timeout: 20_000 })
    // a click before React owns the page opens nothing
    await hydrated(page)
    const sheet = await openGit(page)
    // wide too: the whole window
    await expect
      .poll(async () => {
        const box = await sheet.boundingBox()
        return box && [box.x, box.width, box.height].map(Math.round)
      })
      .toEqual([0, 1280, 800])
    const detail = page.getByTestId('git-detail')
    await detail.waitFor({ timeout: 20_000 })
    expect(await detail.getAttribute('data-split')).toBe('')
    // the first file shows without a pick
    const diff = page.getByTestId('git-diff')
    await expect
      .poll(() => diff.getAttribute('data-git-diff'))
      .toBe('staged:web/src/features/session-git.tsx')
    expect(await diff.locator('[data-row=add]').count()).toBe(6)
    // list left of the diff
    const [list, pane] = await Promise.all([
      page.getByTestId('git-list').boundingBox(),
      diff.boundingBox(),
    ])
    expect(list && pane && list.x + list.width <= pane.x).toBe(true)
    // review comments: a click picks a line, 评论 opens the box, the
    // comment shows under that line and the tray counts it
    const added = diff.locator('[data-row=add]')
    await added.nth(0).click()
    await diff.locator('[data-review-write]').click()
    await diff.getByRole('textbox').fill('这里要处理错误')
    await diff.locator('[data-review-add]').click()
    await diff.locator('[data-review-comment]').waitFor({ timeout: 5_000 })
    const tray = sheet.getByTestId('review-tray')
    await expect.poll(() => tray.innerText()).toContain('1 条评论')
    // keyboard: j picks from the top, J stretches, c writes, Ctrl+Enter adds
    const code = diff.locator('[data-review]')
    await code.focus()
    await page.keyboard.press('j')
    await page.keyboard.press('Shift+J')
    expect(await diff.locator('[data-picked]').count()).toBe(2)
    await page.keyboard.press('c')
    await page.keyboard.type('两行一起看')
    await page.keyboard.press('Control+Enter')
    await expect
      .poll(() => diff.locator('[data-review-comment]').count())
      .toBe(2)
    // Esc with a pick lets go of the pick, not of the sheet
    await added.nth(1).click()
    expect(await diff.locator('[data-review-pick]').count()).toBe(1)
    await page.keyboard.press('Escape')
    expect(await diff.locator('[data-review-pick]').count()).toBe(0)
    expect(await sheet.isVisible()).toBe(true)
    // 发到会话: one message (a toast on this page), the tray empties and
    // the sheet closes to show the composer
    await tray.locator('[data-review-send]').click()
    await sheet.waitFor({ state: 'hidden' })
    const sent = await page.locator('[data-sonner-toast]').first().innerText()
    expect(sent).toContain('web/src/features/session-git.tsx:')
    expect(sent).toContain('已暂存')
    expect(sent).toContain('这里要处理错误')
    expect(sent).toContain('两行一起看')
    await openGit(page)
    expect(await sheet.getByTestId('review-tray').count()).toBe(0)
    // the card's head (path, 改动 / 文件) sticks to the pane's top while
    // the hunks scroll under it
    await page.setViewportSize({ width: 1280, height: 200 })
    await page.waitForTimeout(300)
    const stuck = await diff.evaluate(async (pane) => {
      const head = pane.querySelector('[data-git-card-head]')
      const scroller = [...pane.querySelectorAll<HTMLElement>('*')].find(
        (el) => el.scrollHeight > el.clientHeight + 30 && el.clientHeight > 0,
      )
      if (!head || !scroller) return null
      const top = scroller.getBoundingClientRect().top
      scroller.scrollTop = 30
      await new Promise((done) => requestAnimationFrame(done))
      return {
        scrolled: scroller.scrollTop,
        gap: Math.round(head.getBoundingClientRect().top - top),
      }
    })
    expect(stuck?.scrolled).toBeGreaterThan(0)
    expect(stuck?.gap).toBe(0)
    await page.setViewportSize({ width: 1280, height: 800 })
    // ↓ walks the visible rows: a folder row takes focus without picking,
    // the next file's diff follows
    await detail.locator('[data-git-file]').first().focus()
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.activeElement?.getAttribute('data-git-dir'),
        ),
      )
      .toBe('modified:docs')
    expect(await diff.getAttribute('data-git-diff')).toBe(
      'staged:web/src/features/session-git.tsx',
    )
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() => diff.getAttribute('data-git-diff'))
      .toBe('modified:docs/remote-sessions.md')
    expect(
      await detail
        .locator('[data-git-file="modified:docs/remote-sessions.md"]')
        .getAttribute('aria-current'),
    ).toBe('true')
    // ← folds the focused folder, → unfolds it
    const native = detail.locator(
      '[data-git-dir="modified:native/wezdeck-host"]',
    )
    await native.focus()
    await page.keyboard.press('ArrowLeft')
    expect(await native.getAttribute('aria-expanded')).toBe('false')
    await page.keyboard.press('ArrowRight')
    expect(await native.getAttribute('aria-expanded')).toBe('true')
    // a binary file says so
    await detail
      .locator(
        '[data-git-file="untracked:native/wezdeck-host/session_git_test.go"]',
      )
      .click()
    await expect.poll(() => diff.innerText()).toContain('二进制或特殊文件')
    // a commit in the same list: its changes replace the diff; ↓ moves on
    await detail.locator('[data-git-pick="commit:2f44707"]').first().click()
    const commit = page.getByTestId('git-commit')
    await expect
      .poll(() => commit.getAttribute('data-git-commit'))
      .toBe('2f44707')
    expect(await diff.count()).toBe(0)
    // one file at a time: the commit pane lists its files, no hunks
    expect(
      await commit.locator('[data-git-file^="commitfile:2f44707:"]').count(),
    ).toBe(3)
    expect(await commit.locator('[data-row]').count()).toBe(0)
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() => commit.getAttribute('data-git-commit'))
      .toBe('8b26f35')
    expect(await commit.innerText()).toContain('session-background.tsx')
    // → unfolds the focused commit; its file opens that file's diff
    await page.keyboard.press('ArrowRight')
    const bg = detail.locator(
      '[data-git-file="commitfile:8b26f35:web/src/features/session-background.tsx"]',
    )
    await bg.first().waitFor({ timeout: 5_000 })
    await bg.first().click()
    await expect
      .poll(() => page.getByTestId('git-diff').getAttribute('data-git-diff'))
      .toBe('commitfile:8b26f35:web/src/features/session-background.tsx')
    expect(await commit.count()).toBe(0)
    // ← on the commit row folds it again
    const row = detail.locator('[data-git-pick="commit:8b26f35"]').first()
    await row.focus()
    await page.keyboard.press('ArrowLeft')
    expect(await row.getAttribute('aria-expanded')).toBe('false')
    // (the commit pane beside it, focused back, lists the file itself)
    expect(
      await page
        .getByTestId('git-list')
        .locator(
          '[data-git-file="commitfile:8b26f35:web/src/features/session-background.tsx"]',
        )
        .count(),
    ).toBe(0)
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })
    await context.close()
  })

  it('wide: the list never runs over the detail', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#claude-ask-review`)
    const detail = page.getByTestId('interaction-detail')
    await detail.waitFor({ timeout: 20_000 })
    // boundingBox does not wait, and the list shows only once the page
    // knows it is wide (null until then): poll until both are laid out
    const nav = page.locator('nav[aria-label=交互列表]')
    await expect
      .poll(async () => {
        const [list, box] = await Promise.all([
          nav.boundingBox(),
          detail.boundingBox(),
        ])
        return list && box && list.x + list.width <= box.x
      })
      .toBe(true)
    // every row's tag stays inside the list
    const overflow = await page
      .locator('nav[aria-label=交互列表] button[data-interaction]')
      .evaluateAll((rows) =>
        rows.some((row) => row.scrollWidth > row.clientWidth + 1),
      )
    expect(overflow).toBe(false)
    await context.close()
  })
})
