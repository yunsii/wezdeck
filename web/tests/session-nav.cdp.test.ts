// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-list-reveal.tsx
// covers: web/src/features/session-switcher.tsx web/src/features/session-views.ts web/src/features/session-view-groups.ts web/src/features/session-list-item.tsx web/src/features/session-list-sections.tsx
// covers: web/src/features/session-header.tsx web/src/features/session-list.tsx
// covers: web/src/features/session-split.tsx web/src/features/session-order.ts
// covers: web/src/features/console-jump-keys.ts
// covers: native/wezdeck-host/session_visits.go
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { queueIds, sectionCounts, tintAtTap } from './session-views-probe'

// wezdeck's session keys on the phone (session-switcher.tsx): the header's
// Alt+j jumps between sessions waiting on you; the title opens the switcher
// sheet, and switching replaces the history entry
// so back returns to the list. Runs against remote-test-stack.sh only
// (throwaway attention file, tmux panes made here).
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''

// Navigation cases share one tmux fixture.
// eslint-disable-next-line max-lines-per-function
describe.runIf(attention)('Session keys on the phone', () => {
  let browser: Browser
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-nav-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args])
      .toString()
      .trim()

  // the attention entries as written, so a case can flip one and restore it
  let fixture: Record<string, Record<string, unknown>> = {}
  const writeEntries = (entries: typeof fixture) =>
    writeFileSync(attention, JSON.stringify({ entries }))

  beforeAll(async () => {
    const sessions: Record<string, [string, string?]> = {
      'nav-a': ['waiting', 'permission'],
      'nav-b': ['waiting', 'question'],
      'nav-c': ['running'],
      'nav-d': ['done'],
    }
    const entries: typeof fixture = {}
    // a minute apart, nav-a newest: the list is by time alone
    const now = Date.now()
    for (const [index, [id, [status, waiting]]] of Object.entries(
      sessions,
    ).entries()) {
      const cwd = join(dirname(socket), id)
      mkdirSync(cwd)
      tmux(
        'new-session',
        '-d',
        '-s',
        id,
        '-c',
        cwd,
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
        status,
        waiting_kind: waiting ?? '',
        agent_name: 'claude',
        tmux_window_name: id,
        last_user_prompt: `prompt ${id}`,
        ts: now - index * 60_000,
      }
    }
    fixture = entries
    writeEntries(entries)
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    tmux('kill-server')
  })

  const openList = async (page: Page) => {
    await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
    await page.locator('[data-session=nav-c]').waitFor({ timeout: 20_000 })
  }

  it('Alt+j cycles waiting sessions without a redundant phone chip', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    await page.locator('[data-session=nav-c]').click()
    await page.waitForURL('**/console/sessions/nav-c')
    // the agent's own name stays in 会话信息, not the header
    await expect
      .poll(() => page.getByTestId('session-agent-name').count())
      .toBe(0)
    // A completed session is visible in the switcher but cannot inflate a waiting shortcut.
    expect(await page.getByTestId('next-waiting').count()).toBe(0)
    await page.keyboard.press('Alt+j')
    await page.waitForURL(/\/console\/sessions\/nav-[ab]$/)
    const first = page.url().split('/').at(-1) ?? ''
    // the page swaps in after the URL (view transition): press once the
    // header shows the new session, as a person would
    await expect
      .poll(() =>
        page.getByTestId('session-title').getAttribute('data-session-id'),
      )
      .toBe(first)
    // once inside a waiting session, the thread itself shows the prompt — no redundant header chip
    expect(await page.getByTestId('session-header').innerText()).not.toContain(
      '需要你处理',
    )
    await page.keyboard.press('Alt+j')
    await expect
      .poll(() => page.url().split('/').at(-1))
      .toBe(first === 'nav-a' ? 'nav-b' : 'nav-a')
    // the jumps replaced history: back goes to the list, not nav-c
    await page.goBack()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    await context.close()
  })

  it('the title opens Session info showing the full title', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    await page.locator('[data-session=nav-a]').click()
    await page.waitForURL('**/console/sessions/nav-a')
    await page.getByTestId('session-title').getByTestId('repo-avatar').waitFor()
    await page.getByTestId('session-title').click()
    const sheet = page.getByTestId('session-info')
    await sheet.waitFor()
    await sheet.getByTestId('session-info-title').waitFor()
    const avatar = sheet.getByTestId('repo-avatar').first()
    expect(await avatar.getAttribute('data-tone')).toBeNull()
    expect(await avatar.getByTestId('chat-status-dot').count()).toBe(0)
    await page.keyboard.press('Escape')
    await expect.poll(() => sheet.count()).toBe(0)
    await context.close()
  })

  it('places Session info before repo tickets in the desktop header', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    await page.locator('[data-session=nav-c]').click()
    await page.waitForURL('**/console/sessions/nav-c')
    const controls = await page
      .getByTestId('session-header')
      .evaluate((head) =>
        [...head.querySelectorAll('button')]
          .map((button) => button.getAttribute('data-testid'))
          .filter(
            (id) =>
              id === 'session-info-button' || id === 'session-tickets-button',
          ),
      )
    expect(controls).toEqual(['session-info-button', 'session-tickets-button'])
    await context.close()
  })

  it.each([390, 1280])(
    'session header content centers at %ipx',
    async (width) => {
      const context = await browser.newContext({
        ...(width < 768 ? devices['iPhone 13'] : {}),
        viewport: { width, height: 800 },
        locale: 'zh-CN',
      })
      const page = await context.newPage()
      await openList(page)
      await page.locator('[data-session=nav-c]').click()
      await page.waitForURL('**/console/sessions/nav-c')
      await page
        .getByTestId('session-title')
        .getByTestId('repo-avatar')
        .waitFor()
      const centers = await page.evaluate(() => {
        const center = (el: Element) => {
          const rect = el.getBoundingClientRect()
          return rect.y + rect.height / 2
        }
        const header = document.querySelector('[data-testid=session-header]')!
        const title = header.querySelector('[data-testid=session-title]')!
        return {
          header: center(header),
          title: center(title),
          controls: [...header.querySelectorAll('button')]
            .filter((button) => button !== title && button.offsetWidth > 0)
            .map(center),
        }
      })
      expect(Math.abs(centers.title - centers.header)).toBeLessThanOrEqual(1)
      expect(centers.controls.length).toBeGreaterThan(0)
      expect(
        centers.controls.every(
          (center) => Math.abs(center - centers.title) <= 1,
        ),
      ).toBe(true)
      await context.close()
    },
  )

  it('the info sheet closes by swiping down, not by a small drag', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    await page.locator('[data-session=nav-a]').click()
    await page.waitForURL('**/console/sessions/nav-a')
    const sheet = page.getByTestId('session-info')
    const cdp = await context.newCDPSession(page)
    const drag = async (dy: number) => {
      const box = await sheet.boundingBox()
      if (!box) throw new Error('sheet has no box')
      const x = box.x + box.width / 2
      const y = box.y + 12 // the grab handle
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      })
      for (let step = 1; step <= 10; step++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y: y + (dy * step) / 10 }],
        })
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      })
    }
    // a small drag springs back
    await page.getByTestId('session-title').click()
    await sheet.waitFor()
    await page.waitForTimeout(400)
    await drag(20)
    await page.waitForTimeout(600)
    expect(await sheet.count()).toBe(1)
    // a real swipe down dismisses it
    await drag(320)
    await expect.poll(() => sheet.count(), { timeout: 3_000 }).toBe(0)
    // and a tap on the backdrop above it does too
    await page.getByTestId('session-title').click()
    await sheet.waitFor()
    await page.waitForTimeout(400)
    await page.mouse.click(20, 40)
    await expect.poll(() => sheet.count(), { timeout: 3_000 }).toBe(0)
    await context.close()
  })

  it('wide screen: list and conversation side by side, j moves on', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    await page.locator('[data-session=nav-c]').click()
    await page.waitForURL('**/console/sessions/nav-c')
    // the list stays beside the open conversation, its row marked
    await expect
      .poll(() =>
        page.locator('[data-session=nav-c]').getAttribute('aria-current'),
      )
      .toBe('page')
    expect(await page.getByTestId('session-pane').count()).toBe(1)
    await expect
      .poll(() =>
        page.getByTestId('session-title').getAttribute('data-session-id'),
      )
      .toBe('nav-c')
    await page.keyboard.press('j')
    await expect.poll(() => page.url().split('/').at(-1)).not.toBe('nav-c')
    await context.close()
  })

  // one list: 待处理 · 进行中 · 已处理, each heading counting its rows
  it('phone: 待处理 lists 需要你 above 已完成; 进行中 the running one', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    // no view tabs any more
    expect(await page.getByTestId('session-view-tabs').count()).toBe(0)
    await expect.poll(() => sectionCounts(page)).toEqual([['active', '4']])
    // one list by time: a running row sits among the ones that want you
    expect(await queueIds(page)).toEqual([
      ['problem', 'nav-a'],
      ['problem', 'nav-b'],
      ['running', 'nav-c'],
      ['done', 'nav-d'],
    ])
    // the run ends: nav-c leaves the list for 已处理 (folded, so no row)
    writeEntries({
      ...fixture,
      'nav-c': { ...fixture['nav-c'], status: 'idle' },
    })
    try {
      // waits on the host's next status read (~10 s): hence the 30 s case
      await expect
        .poll(() => sectionCounts(page), { timeout: 15_000 })
        .toEqual([
          ['active', '3'],
          ['handled', '1'],
        ])
      expect(
        await page
          .locator('[data-list-section=handled] [data-session]')
          .count(),
      ).toBe(0)
      await page.getByTestId('handled-toggle').click()
      await page
        .locator('[data-list-section=handled] [data-session=nav-c]')
        .waitFor()
      // the fold is remembered: open after a reload
      await page.reload()
      await page
        .locator('[data-list-section=handled] [data-session=nav-c]')
        .waitFor()
      await page.getByTestId('handled-toggle').click()
    } finally {
      writeEntries(fixture)
    }
    await expect
      .poll(() => queueIds(page).then((r) => r[2]), { timeout: 15_000 })
      .toEqual(['running', 'nav-c'])
    const navC = page.locator('li[data-section=running]')
    expect(await navC.getByTestId('chat-preview').innerText()).toContain(
      'prompt nav-c',
    )
    // a row opens; back returns to the list, last one marked
    expect(await tintAtTap(page, 'nav-c')).toEqual(['nav-c'])
    // the detail open, not only the URL: a back within the same frame left
    // before the page recorded nav-c as last opened (flaky, 2026-12-03)
    await expect
      .poll(() =>
        page.getByTestId('session-title').getAttribute('data-session-id'),
      )
      .toBe('nav-c')
    await page.goBack()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    await expect
      .poll(() =>
        page
          .locator('[data-testid=session-chats] [data-recent]')
          .evaluateAll((rows) =>
            rows.map((row) => [
              (row as HTMLElement).dataset.session,
              // a phone's just-returned row tints (no solid selection)
              row.querySelector('.session-selection') !== null,
            ]),
          ),
      )
      .toEqual([['nav-c', true]])
    await context.close()
  }, 45_000)

  it('wide screen: Alt+j walks 待处理 top down, Alt+l the running one', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    // start outside 待处理: the walk begins at its top
    await page.locator('[data-session=nav-c]').click()
    await page.waitForURL('**/console/sessions/nav-c')
    await expect
      .poll(() =>
        queueIds(page).then((r) => r.filter(([band]) => band !== 'running')),
      )
      .toHaveLength(3)
    // Alt+j walks the rows as painted: 需要你 first, then 已完成
    const pending = (await queueIds(page))
      .filter(([band]) => band !== 'running')
      .map(([, id]) => id)
    for (const id of pending) {
      await page.keyboard.press('Alt+j')
      await page.waitForURL(`**/console/sessions/${id}`)
    }
    await page.keyboard.press('Alt+l')
    await page.waitForURL('**/console/sessions/nav-c')
    await page.keyboard.press('Alt+k')
    await page.waitForURL('**/console/sessions/nav-d')
    await context.close()
  }, 30_000)
  it('wide screen: opening a session scrolls its row into the list view', async () => {
    const context = await browser.newContext({
      // the last row wholly below the fold (no repo headings pad the list)
      viewport: { width: 1280, height: 260 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    const column = page.locator('.vt-split-list')
    await column.waitFor()
    // the list scroller: the row's nearest scrollable ancestor
    const placement = (id: string) =>
      page.locator(`[data-session=${id}]`).evaluate((row) => {
        let node = row.parentElement
        while (
          node &&
          !(
            node.scrollHeight > node.clientHeight &&
            /auto|scroll/.test(getComputedStyle(node).overflowY)
          )
        )
          node = node.parentElement
        const box = node!.getBoundingClientRect()
        const rect = row.getBoundingClientRect()
        return {
          inView: rect.top >= box.top && rect.bottom <= box.bottom + 1,
          top: rect.top,
          scrollTop: node!.scrollTop,
        }
      })
    const ids = ['nav-a', 'nav-b', 'nav-c', 'nav-d']
    const before = await Promise.all(ids.map(placement))
    // the lowest: a half-seen row past the fold gets no edge bar
    const target = ids
      .filter((_, i) => !before[i].inView)
      .sort((a, b) => before[ids.indexOf(b)].top - before[ids.indexOf(a)].top)
      .at(0)
    expect(target, 'a row starts below the short list').toBeTruthy()
    const key = { 'nav-c': 'Alt+l', 'nav-d': 'Alt+k' }[target!] ?? 'Alt+j'
    // the off-screen edge bar must not flash in while the reveal scrolls
    await page.evaluate(() => {
      const w = window as unknown as { edgeSeen: boolean }
      w.edgeSeen = false
      new MutationObserver(() => {
        if (document.querySelector('[data-testid=selected-row-edge]'))
          w.edgeSeen = true
      }).observe(document.body, { childList: true, subtree: true })
    })
    // waiting has two rows: jump until the out-of-view one is open
    for (let i = 0; i < 3 && !page.url().endsWith(`/${target}`); i++) {
      await page.keyboard.press(key)
      await page.waitForTimeout(250)
    }
    await page.waitForURL(`**/console/sessions/${target}`)
    // revealed by scrolling the list, not by the row being moved
    await expect.poll(() => placement(target!).then((p) => p.inView)).toBe(true)
    expect((await placement(target!)).scrollTop).toBeGreaterThan(0)
    await page.waitForTimeout(300)
    expect(
      await page.evaluate(
        () => (window as unknown as { edgeSeen: boolean }).edgeSeen,
      ),
    ).toBe(false)

    // browsing it off screen: an edge bar on the side it went, click returns
    await page.locator(`[data-session=${target}]`).evaluate((row) => {
      let node = row.parentElement
      while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY))
        node = node.parentElement
      node!.scrollTop = 0
    })
    const edge = page.getByTestId('selected-row-edge')
    await expect.poll(() => edge.getAttribute('data-side')).toBe('down')
    // the session's own title, as its row shows it — not the worktree name
    const rowTitle = await page
      .locator(`[data-session="${target}"][aria-current="page"]`)
      .getByTestId('chat-title')
      .first()
      .innerText()
    expect(await page.getByTestId('selected-row-edge-title').innerText()).toBe(
      rowTitle,
    )
    // an opaque surface: rows must not show through the bar
    expect(
      await edge.evaluate((el) => {
        const bg = getComputedStyle(el).backgroundColor
        const alpha = bg.match(/[\d.]+/g)?.[3]
        return alpha === undefined ? 1 : Number(alpha)
      }),
    ).toBe(1)
    await edge.click()
    await expect.poll(() => placement(target!).then((p) => p.inView)).toBe(true)
    await expect.poll(() => edge.count()).toBe(0)

    // gone off the top: the ↑ bar hugs the list's top — no section heading
    // above it any more, so no 36 px gap (2026-12-10)
    const first = page
      .locator('[data-testid=session-chats] [data-session]')
      .first()
    const firstId = await first.getAttribute('data-session')
    await first.click()
    await page.waitForURL(`**/console/sessions/${firstId}`)
    await first.evaluate((row) => {
      let node = row.parentElement
      while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY))
        node = node.parentElement
      if (node) node.scrollTop = node.scrollHeight
    })
    await expect.poll(() => edge.getAttribute('data-side')).toBe('up')
    const gap = await first.evaluate((row) => {
      let node = row.parentElement
      while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY))
        node = node.parentElement
      const bar = document.querySelector('[data-testid=selected-row-edge]')
      return node && bar
        ? bar.getBoundingClientRect().top - node.getBoundingClientRect().top
        : -1
    })
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(8)
    await context.close()
  })

  it('wide screen: 会话 opens the last session again, else the top one', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
    // nothing remembered yet: the top of the list is picked, not a blank pane
    await page.waitForURL(/\/console\/sessions\/[^/?#]+/, { timeout: 20_000 })
    await page.locator('[data-session=nav-b]').click()
    await page.waitForURL('**/console/sessions/nav-b')
    await page.goto(`${base}/zh/console/sessions`)
    await page.waitForURL('**/console/sessions/nav-b', { timeout: 20_000 })
    expect(
      await page.locator('[data-session=nav-b]').getAttribute('aria-current'),
    ).toBe('page')
    await context.close()
  })

  it('an unpaired browser says so at once instead of timing out', async () => {
    const context = await browser.newContext({ locale: 'zh-CN' })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/sessions?remote=1`)
    // well under the 10 s RPC timeout: the missing token is known up front
    await page.getByText(/这台设备还没配对/).waitFor({ timeout: 4_000 })
    await context.close()
  })
})
