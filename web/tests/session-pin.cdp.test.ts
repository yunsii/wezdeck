// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-pin.tsx web/src/features/session-list.tsx
// covers: web/src/features/session-chat-row.tsx web/src/features/session-chat-group.tsx web/src/features/session-chats.ts
// covers: web/src/features/session-reorder.tsx web/src/features/session-list-item.tsx
import { chromium } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { expect, it } from 'vitest'
import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

const sessionRow = (id: string, repo: string, index: number) => ({
  id,
  title: id,
  name: 'codex',
  agent: 'codex',
  status: 'running',
  window: id,
  branch: 'main',
  cwd: repo,
  repo_root: repo,
  worktree: repo,
  repo: 'shared',
  ts: index,
  pane_index: index,
  last_prompt: '',
  transcript: true,
  desk_idle_s: 60,
})

const tagLayout = (row: Locator, previewTestId: string) =>
  row.evaluate((link, previewId) => {
    const preview = link.querySelector(`[data-testid="${previewId}"]`)
    const tagsLine = link.querySelector('[data-testid="session-user-tags"]')
    const tag = tagsLine?.firstElementChild
    if (!preview || !tagsLine || !tag) return null
    return {
      belowPreview:
        tagsLine.getBoundingClientRect().top >=
        preview.getBoundingClientRect().bottom - 1,
      tagFits: tag.scrollWidth <= tag.clientWidth + 1,
    }
  }, previewTestId)

const rowTextBalance = (row: Locator) =>
  row.evaluate((link) => {
    const box = link.getBoundingClientRect()
    const grid = link.querySelector(':scope > span.grid')!
    const title = grid.children[0].getBoundingClientRect()
    const preview = grid.children[1].getBoundingClientRect()
    const avatar = link.querySelector('[data-testid="agent-avatar"]')!
    return {
      height: box.height,
      top: title.top - box.top,
      bottom: box.bottom - preview.bottom,
      avatar: avatar.getBoundingClientRect().width,
    }
  })

async function expectRowLayout(
  row: Locator,
  avatarWidth: number,
  taggedPreview?: string,
) {
  const balance = await rowTextBalance(row)
  expect(balance.height).toBe(72)
  expect(balance.avatar).toBe(avatarWidth)
  if (taggedPreview) {
    expect(await tagLayout(row, taggedPreview)).toEqual({
      belowPreview: true,
      tagFits: true,
    })
  } else {
    expect(Math.abs(balance.top - balance.bottom)).toBeLessThanOrEqual(1)
  }
}

async function checkTagRowStability(
  page: Page,
  row: Locator,
  tags: Map<string, string[]>,
) {
  await page.setViewportSize({ width: 320, height: 850 })
  for (const [id, size] of [
    ['second', 40],
    ['other', 48],
  ] as const) {
    await expectRowLayout(page.locator(`[data-session="${id}"]`), size)
  }
  const geometry = () =>
    row.evaluate((link) => {
      const box = link.getBoundingClientRect()
      const title = link.querySelector('[data-testid="chat-title"]')!
      const preview = link.querySelector('[data-testid="session-preview"]')!
      const avatar = link.querySelector('[data-testid="agent-avatar"]')!
      const sibling = document.querySelector('[data-session="second"]')!
      return {
        height: box.height,
        titleTop: title.getBoundingClientRect().top - box.top,
        previewTop: preview.getBoundingClientRect().top - box.top,
        siblingTop: sibling.getBoundingClientRect().top - box.top,
        avatarWidth: avatar.getBoundingClientRect().width,
      }
    })
  const save = async (remove: string[], add?: string) => {
    await row.press('Shift+F10')
    await page.getByTestId('session-row-tags').click()
    for (const tag of remove)
      await page.getByRole('button', { name: `移除 ${tag}` }).click()
    if (add) await page.getByRole('textbox', { name: '添加标签' }).fill(add)
    await page.getByRole('button', { name: '保存' }).click()
  }
  const baseline = await geometry()
  expect(baseline.height).toBe(72)
  expect(baseline.avatarWidth).toBe(40)
  await save(['待验证', '阻塞', '已完成'])
  await expect.poll(() => tags.get('first')).toEqual(['待跟进'])
  await row.getByText('待跟进').waitFor()
  expect(await geometry()).toEqual(baseline)
  await expectRowLayout(row, 40, 'session-preview')
  await save(['待跟进'])
  await expect.poll(() => tags.get('first')).toEqual([])
  await expect.poll(() => row.getByTestId('session-user-tags').count()).toBe(0)
  const withoutTag = await geometry()
  expect(withoutTag.height).toBe(baseline.height)
  expect(withoutTag.siblingTop).toBe(baseline.siblingTop)
  expect(withoutTag.avatarWidth).toBe(baseline.avatarWidth)
  expect(withoutTag.titleTop).toBeGreaterThan(baseline.titleTop)
  expect(withoutTag.previewTop).toBeGreaterThan(baseline.previewTop)
  const balance = await rowTextBalance(row)
  expect(Math.abs(balance.top - balance.bottom)).toBeLessThanOrEqual(1)
  await save([], '待跟进')
  await expect.poll(() => tags.get('first')).toEqual(['待跟进'])
  await row.getByText('待跟进').waitFor()
  expect(await geometry()).toEqual(baseline)
  await page.setViewportSize({ width: 412, height: 850 })
}

async function checkArchivedRowMenus(page: Page, first: Locator) {
  await page.goto(`${base}/zh/console/sessions`)
  await hydrated(page)
  await first.click({ button: 'right' })
  const archive = page
    .getByTestId('session-row-context-menu')
    .getByRole('menuitem', { name: '归档会话' })
  await archive.click()
  const confirmation = page.getByTestId('session-delete-confirm')
  await confirmation.getByText(/从会话列表移除/).waitFor()
  await confirmation.getByRole('button', { name: '取消' }).click()

  const single = page.locator('[data-session="other"]')
  await single.click({ button: 'right' })
  await page
    .getByTestId('chat-row-context-menu')
    .getByRole('menuitem', { name: '归档会话' })
    .waitFor()
}
// One end-to-end scenario intentionally keeps the full pin/unpin lifecycle together.
// eslint-disable-next-line max-lines-per-function
it('pins one grouped session inside its own repository and restores it on unpin', async () => {
  const browser = await chromium.launch()
  try {
    const root = '/fixture/first/shared'
    const other = '/fixture/second/shared'
    const pins = new Map<string, number>()
    const tags = new Map<string, string[]>()
    tags.set('first', ['待跟进', '待验证', '阻塞', '已完成'])
    const notes = new Map<string, string>()
    let reject = false
    const rows = [
      sessionRow('first', root, 1),
      sessionRow('second', root, 2),
      sessionRow('other', other, 3),
    ]
    const open = async () => {
      const page = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width: 412, height: 850 },
      })
      await page.route('http://127.0.0.1:35791/**', async (route) => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        const headers = {
          'access-control-allow-origin': base,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-allow-private-network': 'true',
        }
        const reply = (json: unknown, status = 200) =>
          route.fulfill({ headers, json, status })
        if (request.method() === 'OPTIONS')
          return route.fulfill({ status: 204, headers })
        if (path === '/api/v1/health')
          return reply({
            api_version: 'v1',
            instance_id: 'test',
            ready: true,
            capabilities: ['remote.read', 'remote.write'],
            observed_at: new Date().toISOString(),
          })
        if (path === '/api/v1/remote/sessions')
          return reply({
            sessions: rows.map((session) => ({
              ...session,
              pinned_at: pins.get(session.id),
              tags: tags.get(session.id),
              follow_up: notes.get(session.id),
            })),
          })
        if (path === '/api/v1/remote/session.pin') {
          if (reject) return reply({ error: 'fixture' }, 500)
          const { id, pinned } = request.postDataJSON() as {
            id: string
            pinned: boolean
          }
          if (pinned) pins.set(id, Date.now())
          else pins.delete(id)
          return reply({ id, pinned_at: pins.get(id) ?? 0 })
        }
        if (path === '/api/v1/remote/session.tags.update') {
          const { id, tags: next } = request.postDataJSON() as {
            id: string
            tags: string[]
          }
          tags.set(id, next)
          return reply({ id, tags: next })
        }
        if (path === '/api/v1/remote/session.follow_up.update') {
          const { id, follow_up } = request.postDataJSON() as {
            id: string
            follow_up: string
          }
          notes.set(id, follow_up)
          return reply({ id, follow_up })
        }
        if (path === '/api/v1/remote/session') {
          const id = new URL(request.url()).searchParams.get('args')
          const sessionId = id ? (JSON.parse(id) as { id: string }).id : 'first'
          return reply({
            ...rows.find((item) => item.id === sessionId),
            id: sessionId,
            start: 0,
            total: 0,
            messages: [],
            meta: [],
            outbox: [],
            background: [],
            subagents: [],
            worktrees: [],
          })
        }
        if (path === '/api/v1/remote/session.skills')
          return reply({ skills: [] })
        return reply({})
      })
      await page.goto(`${base}/zh/console/sessions`)
      await hydrated(page)
      return page
    }
    const page = await open()
    const pageErrors: Array<string> = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const first = page.locator('[data-session="first"]')
    try {
      await first.focus({ timeout: 10_000 })
    } catch (error) {
      await page
        .getByText('Show Error')
        .click()
        .catch(() => undefined)
      const state = await page.evaluate(() => ({
        mode: document.querySelector('main')?.getAttribute('data-remote-mode'),
        rows: document.querySelectorAll('[data-session]').length,
        route: location.pathname,
        body: document.body.innerText.slice(0, 1200),
      }))
      throw new Error(
        `first row focus failed: ${String(error)}; state=${JSON.stringify(state)}; pageErrors=${JSON.stringify(pageErrors)}`,
      )
    }
    await checkTagRowStability(page, first, tags)
    await first.press('Shift+F10')
    await page.getByTestId('session-row-tags').click()
    await page.getByRole('button', { name: '移除 待跟进' }).waitFor()
    // the editor holds only the kept tag (已完成 is also a status chip label)
    for (const tag of ['待验证', '阻塞', '已完成'])
      expect(
        await page.getByRole('button', { name: `移除 ${tag}` }).count(),
      ).toBe(0)
    await page.keyboard.press('Escape')
    await page.getByTestId('session-tag-filter').click()
    await page
      .getByRole('button', { name: /待跟进/ })
      .last()
      .click()
    await expect.poll(() => page.locator('[data-session]').count()).toBe(1)
    await page.getByTestId('session-tag-filter').click()
    await page.getByRole('button', { name: '全部会话' }).click()
    await expect.poll(() => page.locator('[data-session]').count()).toBe(3)
    await first.press('Shift+F10')
    const action = page.getByTestId('session-row-pin')
    await action.waitFor({ timeout: 5_000 })
    await action.focus()
    await page.keyboard.press('Enter')
    const section = page.locator(`[data-repo-key="${root}"]`)
    await section.locator('[data-session="first"][data-pinned]').waitFor()
    await expectRowLayout(first, 48, 'chat-preview')
    expect(await page.locator('[data-session="first"]').count()).toBe(1)
    expect(
      await page.locator(`[data-repo-key="${other}"] [data-pinned]`).count(),
    ).toBe(0)
    await expect
      .poll(() => section.getByTestId('chat-group-pinned').textContent())
      .toBe('1')
    await section.getByTestId('chat-group-toggle').click()
    await expectRowLayout(section.getByTestId('chat-group-toggle'), 48)
    expect(await section.getByTestId('chat-group-pinned').textContent()).toBe(
      '1',
    )
    expect(await section.locator('[data-session="second"]').count()).toBe(0)
    expect(await first.isVisible()).toBe(true)
    await expect.poll(() => pins.has('first')).toBe(true)

    const otherDevice = await open()
    await otherDevice.locator('[data-session="first"][data-pinned]').waitFor()
    reject = true
    await first.click({ button: 'right' })
    await action.click()
    await first.and(page.locator('[data-pinned]')).waitFor()
    await page.locator('[data-sonner-toast][data-type="error"]').waitFor()
    reject = false
    await first.click({ button: 'right' })
    await action.click()
    await expect.poll(() => pins.has('first')).toBe(false)
    await section.locator('[data-group] [data-session="first"]').waitFor()
    expect(
      await section
        .getByTestId('chat-group-toggle')
        .getAttribute('aria-expanded'),
    ).toBe('true')
    expect(await section.getByTestId('chat-group-pinned').count()).toBe(0)
    await first.click()
    await page.getByTestId('session-title').click()
    await page.getByRole('button', { name: '添加跟进备注' }).click()
    await page.getByRole('textbox', { name: '跟进备注' }).fill('下周复查接口')
    await page.getByRole('button', { name: '保存' }).click()
    await expect.poll(() => notes.get('first')).toBe('下周复查接口')
    await page.getByText('下周复查接口').waitFor()
    // the note editor's close pops its history entry (back-layer) after the
    // save settles; a goto issued before that traversal gets aborted by it
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (history.state as { __wdLayers?: Array<string> } | null)?.__wdLayers
              ?.length,
        ),
      )
      .toBe(1)

    await checkArchivedRowMenus(page, first)
  } finally {
    await browser.close()
  }
}, 35_000)

// Drag order is the host's (chat_order.go, Go-tested); here the browser side:
// the menu mode, the handle by keys and by pointer, Alt+Shift+arrows on a row,
// the optimistic write and a reload reading the saved order back.
it('reorders rows in a repository by handle, pointer and row keys', async () => {
  const browser = await chromium.launch()
  try {
    const root = '/fixture/order/app'
    const tree = (name: string) => `${root}/.worktrees/${name}`
    const rows = ['alpha', 'beta', 'gamma'].map((name, index) => ({
      ...sessionRow(name, tree(name), index + 1),
      repo_root: root,
      repo: 'app',
    }))
    let saved = rows.map((row) => row.worktree)
    const writes: Array<Array<string>> = []
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 412, height: 850 },
    })
    await page.route('http://127.0.0.1:35791/**', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      const headers = {
        'access-control-allow-origin': base,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-private-network': 'true',
      }
      const reply = (json: unknown) => route.fulfill({ headers, json })
      if (request.method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers })
      if (path === '/api/v1/health')
        return reply({
          api_version: 'v1',
          instance_id: 'test',
          ready: true,
          capabilities: ['remote.read', 'remote.write'],
          observed_at: new Date().toISOString(),
        })
      if (path === '/api/v1/remote/sessions')
        return reply({ sessions: rows, chat_order: { [root]: saved } })
      if (path === '/api/v1/remote/session.order') {
        const { keys } = request.postDataJSON() as { keys: Array<string> }
        writes.push(keys)
        saved = keys
        return reply({ ok: true, keys })
      }
      return reply({})
    })
    await page.goto(`${base}/zh/console/sessions`)
    await hydrated(page)
    const painted = () =>
      page
        .locator('[data-testid=session-chats] li[data-reorder]')
        .evaluateAll((items) =>
          items.map((li) =>
            (li as HTMLElement).dataset.reorder?.split('/').pop(),
          ),
        )
    await expect.poll(painted).toEqual(['alpha', 'beta', 'gamma'])

    // the row menu puts the repository in reorder mode
    await page.locator('[data-session="beta"]').click({ button: 'right' })
    await page.getByTestId('session-row-reorder').click()
    await page.getByTestId('reorder-bar').waitFor()
    const handles = page.getByTestId('reorder-handle')
    await expect.poll(() => handles.count()).toBe(3)
    // a tap on a row does not open it in this mode
    await page.locator('[data-session="alpha"]').click()
    expect(page.url()).toMatch(/\/console\/sessions$/)

    // handle + ↑: beta first, saved at once
    await handles.nth(1).focus()
    await page.keyboard.press('ArrowUp')
    await expect.poll(painted).toEqual(['beta', 'alpha', 'gamma'])
    await expect
      .poll(() => writes.at(-1)?.map((k) => k.split('/').pop()))
      .toEqual(['beta', 'alpha', 'gamma'])

    // pointer drag: gamma's handle up past alpha's middle
    const gamma = await handles.nth(2).boundingBox()
    const alpha = await page.locator('li[data-reorder$="/alpha"]').boundingBox()
    await page.mouse.move(
      gamma!.x + gamma!.width / 2,
      gamma!.y + gamma!.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(gamma!.x + gamma!.width / 2, alpha!.y + 8, {
      steps: 6,
    })
    await expect.poll(painted).toEqual(['beta', 'gamma', 'alpha'])
    await page.mouse.up()
    await expect
      .poll(() => writes.at(-1)?.map((k) => k.split('/').pop()))
      .toEqual(['beta', 'gamma', 'alpha'])

    // 完成 leaves the mode; Alt+Shift+↓ on a focused row still moves it
    await page.getByTestId('reorder-done').click()
    await expect.poll(() => handles.count()).toBe(0)
    await page.locator('[data-session="beta"]').focus()
    await page.keyboard.press('Alt+Shift+ArrowDown')
    await expect.poll(painted).toEqual(['gamma', 'beta', 'alpha'])

    // a reload paints the saved order (once the last move reached the host;
    // the first paint may be the persisted cache, the refetch settles it)
    await expect.poll(() => writes.length).toBe(3)
    await page.reload()
    await hydrated(page)
    await expect
      .poll(painted, { timeout: 15_000 })
      .toEqual(['gamma', 'beta', 'alpha'])
  } finally {
    await browser.close()
  }
}, 35_000)
