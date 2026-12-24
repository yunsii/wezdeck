// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-placement.ts web/src/features/session-list-sections.tsx
// covers: web/src/features/session-view-groups.ts web/src/features/placed-mark.tsx
// covers: native/wezdeck-host/session_inbox.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { approveDevice } from './approve-device'
import { hydrated } from './hydrated'

// 拖动排序 (session-placement.ts): a row dragged with the mouse, held and
// moved with a finger, or moved with Alt+↑ / Alt+↓ sorts where it was
// dropped, saved on the host's inbox record (session_inbox.go `place`) so
// every device shows it; 恢复自动排序 puts it back in time order.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const sessionsFile =
  process.env.WEZDECK_TEST_SESSIONS ?? `${attention}.sessions.json`

const IDS = ['place-a', 'place-b', 'place-c']

describe.runIf(attention && devicesFile)('拖动排序 in the 会话 list', () => {
  let browser: Browser
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-place-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args])
      .toString()
      .trim()

  beforeAll(async () => {
    const now = Date.now()
    const entries: Record<string, unknown> = {}
    // a newest, c oldest: the list reads a, b, c
    IDS.forEach((id, i) => {
      // each in its own directory: one directory would make them one group
      const dir = mkdtempSync(join(tmpdir(), `wd-${id}-`))
      tmux(
        'new-session',
        '-d',
        '-s',
        id,
        '-c',
        dir,
        '-x',
        '100',
        '-y',
        '20',
        'cat',
      )
      entries[id] = {
        session_id: id,
        tmux_socket: socket,
        tmux_session: id,
        tmux_pane: tmux('display-message', '-p', '-t', id, '#{pane_id}'),
        status: 'done',
        agent_name: 'claude',
        tmux_window_name: id,
        ts: now - i * 60_000,
      }
    })
    writeFileSync(attention, JSON.stringify({ entries }))
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    tmux('kill-server')
  })

  const inbox = (id: string) => {
    const store = JSON.parse(readFileSync(sessionsFile, 'utf8')) as {
      sessions: Partial<Record<string, { inbox?: Record<string, unknown> }>>
      by_agent: Partial<Record<string, string>>
    }
    return store.sessions[store.by_agent[id] ?? '']?.inbox ?? {}
  }
  const order = (page: Page) =>
    page
      .locator(
        '[data-list-section=active] li[data-chat-row]:not([data-leaving])',
      )
      .evaluateAll((rows) =>
        rows
          .map((row) => row.querySelector('[data-session]'))
          .map((link) => link?.getAttribute('data-session') ?? ''),
      )
  const rowOf = (page: Page, id: string) =>
    page.locator(`[data-session=${id}]`).first()
  const open = async (page: Page) => {
    await page.goto(`${base}/zh/console/sessions`)
    await hydrated(page)
    await rowOf(page, 'place-c').waitFor({ timeout: 15_000 })
    await expect.poll(() => order(page), { timeout: 10_000 }).toEqual(IDS)
  }
  const unplace = async (page: Page, id: string) => {
    await rowOf(page, id).click({ button: 'right' })
    await page.getByTestId('chat-row-unplace').click()
    await expect.poll(() => inbox(id).sort_at ?? 0, { timeout: 10_000 }).toBe(0)
  }

  it('mouse drag, keyboard, 恢复自动排序, touch hold-and-move', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await approveDevice(page)
    await open(page)

    // drag c above a: it lands on top, marked, and nothing opened
    const from = await rowOf(page, 'place-c').boundingBox()
    const to = await rowOf(page, 'place-a').boundingBox()
    if (!from || !to) throw new Error('rows have no box')
    const url = page.url()
    await page.mouse.move(from.x + 40, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + 40, from.y + from.height / 2 - 20, {
      steps: 4,
    })
    await page.getByTestId('place-line').waitFor({ timeout: 5_000 })
    await page.mouse.move(to.x + 40, to.y + 4, { steps: 8 })
    await page.mouse.up()
    await expect
      .poll(() => order(page), { timeout: 10_000 })
      .toEqual(['place-c', 'place-a', 'place-b'])
    expect(page.url()).toBe(url)
    await expect
      .poll(() => Number(inbox('place-c').sort_at ?? 0), { timeout: 10_000 })
      .toBeGreaterThan(0)
    await rowOf(page, 'place-c')
      .locator('xpath=ancestor::li[1]')
      .getByTestId('row-placed')
      .waitFor({ timeout: 5_000 })

    // the same order after a reload: it came from the host
    await page.reload()
    await hydrated(page)
    await expect
      .poll(() => order(page), { timeout: 15_000 })
      .toEqual(['place-c', 'place-a', 'place-b'])

    // Alt+↓ on the focused row moves it one place down
    await rowOf(page, 'place-a').focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect
      .poll(() => order(page), { timeout: 10_000 })
      .toEqual(['place-c', 'place-b', 'place-a'])

    // 恢复自动排序 on both: back in time order
    await unplace(page, 'place-c')
    await unplace(page, 'place-a')
    await expect.poll(() => order(page), { timeout: 10_000 }).toEqual(IDS)
    await context.close()

    // touch: hold, then move, drags instead of opening the menu
    await touchDrag()
  }, 120_000)

  const touchDrag = async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await approveDevice(page)
    await open(page)
    const cdp = await context.newCDPSession(page)
    const from = await rowOf(page, 'place-a').boundingBox()
    const to = await rowOf(page, 'place-c').boundingBox()
    if (!from || !to) throw new Error('rows have no box')
    const x = from.x + from.width / 2
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: y === undefined ? [] : [{ x, y }],
      })
    await touch('touchStart', from.y + from.height / 2)
    // the hold opens the row menu; moving on closes it and drags
    await page.getByTestId('chat-row-context-menu').waitFor({ timeout: 5_000 })
    for (let y = from.y + from.height / 2; y <= to.y + to.height - 4; y += 12)
      await touch('touchMove', y)
    await touch('touchMove', to.y + to.height - 4)
    await page.getByTestId('place-line').waitFor({ timeout: 5_000 })
    await touch('touchEnd')
    await expect
      .poll(() => order(page), { timeout: 10_000 })
      .toEqual(['place-b', 'place-c', 'place-a'])
    await expect(
      page.getByTestId('chat-row-context-menu').isVisible(),
    ).resolves.toBe(false)
    await expect
      .poll(() => Number(inbox('place-a').sort_at ?? 0), { timeout: 10_000 })
      .toBeGreaterThan(0)
    await context.close()
  }
})
