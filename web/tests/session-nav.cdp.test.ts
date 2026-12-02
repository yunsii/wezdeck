// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-list-reveal.tsx
// covers: web/src/features/session-switcher.tsx web/src/features/session-status-strip.tsx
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

  beforeAll(async () => {
    const sessions: Record<string, [string, string?]> = {
      'nav-a': ['waiting', 'permission'],
      'nav-b': ['waiting', 'question'],
      'nav-c': ['running'],
      'nav-d': ['done'],
    }
    const entries: Record<string, unknown> = {}
    for (const [id, [status, waiting]] of Object.entries(sessions)) {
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
        ts: Date.now(),
      }
    }
    writeFileSync(attention, JSON.stringify({ entries }))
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
    await page
      .getByTestId('session-title')
      .getByTestId('agent-avatar')
      .waitFor()
    await page.getByTestId('session-title').click()
    const sheet = page.getByTestId('session-info')
    await sheet.waitFor()
    await sheet.getByTestId('session-info-title').waitFor()
    const avatar = sheet.getByTestId('agent-avatar').first()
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
        .getByTestId('agent-avatar')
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

  // the old terminal right-status counter, as chips: same rows as Alt+j/l/k
  const stripCounts = (page: Page) =>
    page
      .getByTestId('session-status-strip')
      .locator('[data-status]')
      .evaluateAll((chips) =>
        chips.map((chip) => [
          (chip as HTMLElement).dataset.status,
          (chip as HTMLElement).dataset.count,
        ]),
      )

  it('phone: the status strip in the list head counts and cycles in the list', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    const strip = page.getByTestId('session-status-strip')
    await expect
      .poll(() =>
        strip.evaluate((el) => !!el.closest('[data-testid=sticky-bar]')),
      )
      .toBe(true)
    await expect
      .poll(() => stripCounts(page))
      .toEqual([
        ['waiting', '2'],
        ['running', '1'],
        ['done', '1'],
      ])
    const cycled = () =>
      page
        .locator('[data-testid=session-chats] .row-cycled')
        .evaluateAll((rows) =>
          rows.map((row) => (row as HTMLElement).dataset.session),
        )
    // 运行中 highlights the next one in the list; it does not open it
    await strip.locator('[data-status=running]').click()
    await expect.poll(cycled).toEqual(['nav-c'])
    expect(page.url()).toMatch(/\/console\/sessions(\?[^/]*)?$/)
    // one running: the next tap stays on it
    await strip.locator('[data-status=running]').click()
    await expect.poll(cycled).toEqual(['nav-c'])
    // 已完成 / 等你 want an action: they open (push, back returns)
    await strip.locator('[data-status=done]').click()
    await page.waitForURL('**/console/sessions/nav-d')
    await page.goBack()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    // back on the list, the one just left keeps the selected bar
    await expect
      .poll(() =>
        page
          .locator('[data-testid=session-chats] [data-recent]')
          .evaluateAll((rows) =>
            rows.map((row) => [
              (row as HTMLElement).dataset.session,
              row.classList.contains('row-selected'),
            ]),
          ),
      )
      .toEqual([['nav-d', true]])
    await strip.locator('[data-status=waiting]').click()
    await page.waitForURL(/\/console\/sessions\/nav-[ab]$/)
    await page.goBack()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    // a stop on the last-opened row keeps its bar and still shows the tint
    await page.locator('[data-session=nav-c]').click()
    await page.waitForURL('**/console/sessions/nav-c')
    await page.goBack()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    await strip.locator('[data-status=running]').click()
    const navC = page.locator(
      '[data-testid=session-chats] [data-session=nav-c]',
    )
    await expect
      .poll(() =>
        navC.evaluate((row) => ({
          bar: row.classList.contains('row-selected'),
          cycled: row.classList.contains('row-cycled'),
          tinted: getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)',
        })),
      )
      .toEqual({ bar: true, cycled: true, tinted: true })
    await context.close()
  })

  it('wide screen: the status strip is pinned under the list column', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await openList(page)
    const strip = page
      .getByTestId('split-foot')
      .getByTestId('session-status-strip')
    await strip.waitFor()
    const column = page.locator('.vt-split-list')
    const [stripBox, columnBox] = await Promise.all([
      strip.boundingBox(),
      column.boundingBox(),
    ])
    // at the column's bottom edge, not after the last row
    expect(
      columnBox!.y + columnBox!.height - (stripBox!.y + stripBox!.height),
    ).toBeLessThan(16)
    await strip.locator('[data-status=running]').click()
    await page.waitForURL('**/console/sessions/nav-c')
    await strip.locator('[data-status=waiting]').click()
    await page.waitForURL(/\/console\/sessions\/nav-[ab]$/)
    await context.close()
  })
  it('wide screen: opening a session scrolls its row into the list view', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 330 },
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
          scrollTop: node!.scrollTop,
        }
      })
    const ids = ['nav-a', 'nav-b', 'nav-c', 'nav-d']
    const before = await Promise.all(ids.map(placement))
    const target = ids.find((_, i) => !before[i].inView)
    expect(target, 'a row starts below the short list').toBeTruthy()
    const strip = page
      .getByTestId('split-foot')
      .getByTestId('session-status-strip')
    const kind = { 'nav-c': 'running', 'nav-d': 'done' }[target!] ?? 'waiting'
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
    for (let i = 0; i < 2 && !page.url().endsWith(`/${target}`); i++)
      await strip.locator(`[data-status=${kind}]`).click()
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
