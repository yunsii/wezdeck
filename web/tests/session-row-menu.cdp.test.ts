// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-row-manage.tsx web/src/features/session-row-menu.tsx web/src/features/session-list.tsx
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

// The title bar's tag panel: ⋯ opens a tag's colour, rename and delete
// for every session; rows and the 系统 markers filter.
async function checkTagPanel(
  page: Page,
  first: Locator,
  tags: Map<string, string[]>,
  colors: Map<string, string>,
) {
  const panel = page.getByTestId('session-tag-panel')
  const edit = page.getByTestId('session-tag-edit')
  const openPanel = async () => {
    await page.getByTestId('session-tag-filter').click()
    await panel.waitFor()
  }
  await openPanel()
  // ⋯ opens 编辑标签; back leaves without writing
  await panel.getByRole('button', { name: '编辑「待跟进」' }).click()
  await edit.getByRole('radio', { name: '红' }).click()
  await page.getByRole('button', { name: '返回' }).click()
  await panel.waitFor()
  expect(colors.get('待跟进')).toBeUndefined()
  // name and colour are a draft until 完成, which saves both
  await panel.getByRole('button', { name: '编辑「复查」' }).click()
  await edit.getByRole('radio', { name: '紫' }).click()
  await edit.getByRole('radio', { name: '紫' }).press('ArrowRight')
  await edit.getByRole('textbox', { name: '名称' }).fill('复核')
  expect(colors.get('复查')).toBeUndefined()
  await page.getByRole('button', { name: '完成' }).click()
  await panel.waitFor()
  await expect.poll(() => tags.get('second')).toEqual(['复核'])
  expect(tags.get('first')).toEqual(['待跟进', '复核'])
  expect(colors.get('复核')).toBe('teal')
  await expect
    .poll(() =>
      first.locator('[data-user-tag="复核"]').getAttribute('data-color'),
    )
    .toBe('teal')
  // a row filters by its tag
  await panel.locator('[data-managed-tag="待跟进"] [aria-pressed]').click()
  await expect.poll(() => page.locator('[data-session]').count()).toBe(1)
  // 系统: the host's 可升级 marker filters too
  await openPanel()
  await panel
    .locator('[aria-pressed]:has([data-system-tag="system:upgrade"])')
    .click()
  await expect
    .poll(() =>
      page
        .locator('[data-session]')
        .evaluateAll((items) =>
          items.map((row) => (row as HTMLElement).dataset.session),
        ),
    )
    .toEqual(['other'])
  // delete is the page's last row and asks in place
  await openPanel()
  await panel.getByRole('button', { name: '编辑「复核」' }).click()
  await edit.getByRole('button', { name: '删除标签' }).click()
  await edit.getByText('从 2 个会话移除「复核」？').waitFor()
  await edit.getByRole('button', { name: '删除', exact: true }).click()
  await expect.poll(() => tags.get('first')).toEqual(['待跟进'])
  expect(tags.get('second')).toEqual([])
  await panel.getByRole('button', { name: '全部会话' }).click()
  await expect.poll(() => page.locator('[data-session]').count()).toBe(3)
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
// One scenario keeps the row menu's lifecycle together: tags (and the row
// holding still as they change), the tag filter, the follow-up note, archive.
it('edits tags, filters by tag, notes a follow-up and offers archive from row menus', async () => {
  const browser = await chromium.launch()
  try {
    const root = '/fixture/first/shared'
    const other = '/fixture/second/shared'
    const tags = new Map<string, string[]>()
    tags.set('first', ['待跟进', '待验证', '阻塞', '已完成'])
    const notes = new Map<string, string>()
    const colors = new Map<string, string>()
    const upgrades = new Map<string, { reason: string }>()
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
              tags: tags.get(session.id),
              follow_up: notes.get(session.id),
              upgrade: upgrades.get(session.id),
            })),
            tag_colors: Object.fromEntries(colors),
          })
        if (path === '/api/v1/remote/session.tags.update') {
          const { id, tags: next } = request.postDataJSON() as {
            id: string
            tags: string[]
          }
          tags.set(id, next)
          return reply({ id, tags: next })
        }
        if (path === '/api/v1/remote/session.tag_color.update') {
          const { tag, color } = request.postDataJSON() as {
            tag: string
            color: string
          }
          if (color) colors.set(tag, color)
          else colors.delete(tag)
          return reply({ ok: true, tag_colors: Object.fromEntries(colors) })
        }
        if (path === '/api/v1/remote/session.tag.manage') {
          const { tag, action, to } = request.postDataJSON() as {
            tag: string
            action: string
            to?: string
          }
          for (const [id, list] of tags)
            tags.set(id, [
              ...new Set(
                list
                  .map((item) => (item === tag ? (to ?? '') : item))
                  .filter(Boolean),
              ),
            ])
          const color = colors.get(tag)
          colors.delete(tag)
          if (action === 'rename' && color) colors.set(to!, color)
          return reply({ ok: true, tag_colors: Object.fromEntries(colors) })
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
    // another session's tag: the editor offers it to pick
    tags.set('second', ['复查'])
    // and a host marker, filterable from the panel's 系统 group
    upgrades.set('other', { reason: 'version' })
    // refetch now (react-query's focus refetch), not at the next poll
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange')),
    )
    await page
      .locator('[data-session="second"]')
      .getByText('复查')
      .waitFor({ timeout: 10_000 })
    await first.press('Shift+F10')
    await page.getByTestId('session-row-tags').click()
    await page.getByRole('button', { name: '移除 待跟进' }).waitFor()
    // the editor holds only the kept tag (已完成 is also a status chip label)
    for (const tag of ['待验证', '阻塞', '已完成'])
      expect(
        await page.getByRole('button', { name: `移除 ${tag}` }).count(),
      ).toBe(0)
    // the box's own room (its padding, beside the chips) focuses the input
    const field = page.getByTestId('session-tags-field')
    const box = (await field.boundingBox())!
    await field.click({ position: { x: box.width / 2, y: box.height - 3 } })
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      )
      .toBe('添加标签')
    // an existing tag is picked, not retyped; colours live in the panel
    await page.getByRole('button', { name: '添加「复查」' }).click()
    await page.getByRole('button', { name: '移除 复查' }).waitFor()
    expect(await page.getByRole('radiogroup').count()).toBe(0)
    await page.getByRole('button', { name: '保存' }).click()
    await expect.poll(() => tags.get('first')).toEqual(['待跟进', '复查'])
    await checkTagPanel(page, first, tags, colors)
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
