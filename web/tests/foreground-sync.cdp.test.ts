// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/foreground-sync.tsx web/src/features/console-shell.tsx
// covers: web/src/features/session-list.tsx web/src/features/session-header.tsx
// covers: web/src/features/console-sessions.tsx web/src/features/session-while-shown.ts
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { showHandled } from './list-fold'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''

async function wake(page: Page) {
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  )
}

/**
 * Wake and record every notice phase for `ms`. A successful foreground
 * reconcile is silent by design, so the success path asserts `[]`.
 */
async function wakePhases(page: Page, testId: string, ms = 1200) {
  return page.evaluate(
    async ({ testId: id, ms: wait }) => {
      const seen: Array<string> = []
      const observer = new MutationObserver(() => {
        const state = document
          .querySelector(`[data-testid=${id}]`)
          ?.getAttribute('data-state')
        if (state && seen.at(-1) !== state) seen.push(state)
      })
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-state'],
      })
      document.dispatchEvent(new Event('visibilitychange'))
      await new Promise((resolve) => setTimeout(resolve, wait))
      observer.disconnect()
      return seen
    },
    { testId, ms },
  )
}

describe('foreground sync status', () => {
  let browser: Browser
  let savedAttention = ''
  beforeAll(async () => {
    if (attention) {
      savedAttention = readFileSync(attention, 'utf8')
      writeFileSync(attention, JSON.stringify({ entries: {} }))
    }
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
    if (attention) writeFileSync(attention, savedAttention)
  })

  it('stays silent on a successful wake and only hints on failure', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await showHandled(page)
    await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
    await page.getByTestId('sticky-bar').waitFor()
    await page
      .getByText('现在没有正在运行的 Agent 会话。')
      .waitFor({ timeout: 20_000 })
    await expect
      .poll(() => page.getByTestId('foreground-sync-list').count())
      .toBe(0)
    expect(
      await page
        .locator('main[data-deck] > [data-testid=foreground-sync]')
        .count(),
    ).toBe(0)

    // successful wake: no loading, no synced pill — the cache is the truth
    expect(await wakePhases(page, 'foreground-sync-list')).toEqual([])

    const status = page.getByTestId('foreground-sync-list')
    await context.setOffline(true)
    await wake(page)
    await expect.poll(() => status.getAttribute('data-state')).toBe('failed')
    expect(await status.innerText()).toContain('上次成功')
    await expect.poll(() => status.count(), { timeout: 5_000 }).toBe(0)

    await context.setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    // recovery reconciles silently too: any visible failure hint just clears
    await expect.poll(() => status.count(), { timeout: 20_000 }).toBe(0)
    await context.close()
  }, 50_000)

  it('shows only the failure hint in the desktop split header', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await showHandled(page)
    await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
    // the column (no tool bar under its title since the view tabs went)
    await page.locator('.vt-split-list').waitFor()
    await page
      .getByText('现在没有正在运行的 Agent 会话。')
      .waitFor({ timeout: 20_000 })
    // success stays silent; only a failure shows, as the head's title
    expect(await wakePhases(page, 'foreground-sync-list')).toEqual([])
    await context.setOffline(true)
    await wake(page)
    const status = page.getByTestId('foreground-sync-list')
    await expect
      .poll(() => status.getAttribute('data-state'), { timeout: 20_000 })
      .toBe('failed')
    // the page's state is said in its title bar (web-ux.md §11)
    // in the column's title bar, above the list (not over its rows)
    const inHead = await page.evaluate(() => {
      const hint = document.querySelector('[data-testid=foreground-sync-list]')!
      const list = document.querySelector('[data-testid=split-body]')!
      return (
        hint.closest('aside') === list.closest('aside') &&
        hint.getBoundingClientRect().bottom <=
          list.getBoundingClientRect().top + 1
      )
    })
    expect(inHead).toBe(true)
    await context.close()
  }, 30_000)

  it.runIf(attention)(
    'shows detail status as the header subtitle without moving the thread',
    async () => {
      const socket = join(mkdtempSync(join(tmpdir(), 'wd-sync-')), 'sock')
      const tmux = (...args: Array<string>) =>
        execFileSync('tmux', ['-S', socket, ...args])
          .toString()
          .trim()
      const previous = readFileSync(attention, 'utf8')
      try {
        tmux(
          'new-session',
          '-d',
          '-s',
          'sync-demo',
          '-c',
          dirname(socket),
          'cat',
        )
        writeFileSync(
          attention,
          JSON.stringify({
            entries: {
              'sync-demo': {
                session_id: 'sync-demo',
                tmux_socket: socket,
                tmux_session: 'sync-demo',
                tmux_pane: tmux(
                  'display-message',
                  '-p',
                  '-t',
                  'sync-demo',
                  '#{pane_id}',
                ),
                status: 'running',
                agent_name: 'claude',
                last_user_prompt: 'sync status fixture',
                ts: Date.now(),
              },
            },
          }),
        )
        for (const width of [390, 1280]) {
          const context = await browser.newContext({
            viewport: { width, height: 800 },
            locale: 'zh-CN',
          })
          const page = await context.newPage()
          await showHandled(page)
          await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
          await page
            .locator('[data-session=sync-demo]')
            .waitFor({ timeout: 20_000 })
          await page.locator('[data-session=sync-demo]').click()
          await page.getByTestId('session-header').waitFor()
          await expect
            .poll(() =>
              page.getByTestId('session-title').getAttribute('data-session-id'),
            )
            .toBe('sync-demo')
          await expect
            .poll(() => page.getByTestId('foreground-sync-detail').count())
            .toBe(0)
          const measure = () =>
            page.evaluate(() => {
              const header = document.querySelector(
                '[data-testid=session-header]',
              )!
              const thread = document.querySelector(
                '[data-testid=session-thread-scroll]',
              )!
              const composer = document.getElementById('session-composer')!
              return {
                headerHeight: header.getBoundingClientRect().height,
                threadTop: thread.getBoundingClientRect().top,
                composerTop: composer.getBoundingClientRect().top,
              }
            })
          const before = await measure()
          expect(await wakePhases(page, 'foreground-sync-detail')).toEqual([])
          const during = await measure()
          expect(during).toEqual(before)
          // only a failed sync shows, in the subtitle's place
          await context.setOffline(true)
          await wake(page)
          const status = page.getByTestId('foreground-sync-detail')
          await expect
            .poll(() => status.getAttribute('data-state'), { timeout: 20_000 })
            .toBe('failed')
          const inHeader = await page.evaluate(() =>
            document
              .querySelector('[data-testid=session-header]')!
              .contains(
                document.querySelector('[data-testid=foreground-sync-detail]'),
              ),
          )
          expect(inHeader).toBe(true)
          // the subtitle line is there either way: nothing below moves
          expect(await measure()).toEqual(before)
          expect(await page.getByTestId('foreground-sync-list').count()).toBe(0)
          await expect.poll(() => status.count(), { timeout: 5_000 }).toBe(0)
          await context.close()
        }
      } finally {
        writeFileSync(attention, previous)
        tmux('kill-server')
      }
    },
    70_000,
  )
})
