// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-row.tsx web/src/features/session-spawn.ts web/src/features/session-spawn-card.tsx web/src/features/session-spawn-rows.tsx
// covers: web/src/features/session-chats.ts web/src/features/session-chat-group.tsx
// covers: native/wezdeck-host/session_spawn_web.go
// A split proposal confirmed by keyboard alone, then its group across two
// repositories as one list row: creating, failed and running members.
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const shots = process.env.WEZDECK_SHOT_DIR

const row = (id: string, repo: string, over: Record<string, unknown> = {}) => ({
  id,
  agent: 'claude',
  name: 'claude',
  window: '',
  cwd: `/${repo}/${id}`,
  branch: `dev/${id}`,
  status: 'idle',
  last_prompt: '',
  title: id,
  ts: Date.now(),
  order_at: Date.now(),
  transcript: true,
  desk_idle_s: 0,
  repo,
  repo_label: repo,
  repo_root: `/${repo}`,
  worktree: `/${repo}/${id}`,
  tmux_pane: `%${id}`,
  inbox: { in: true },
  ...over,
})
const task = (key: string, title: string, over: Record<string, unknown>) => ({
  key,
  title,
  goal: `${title}的目标`,
  done: ['构建通过'],
  base: 'origin',
  agent: 'claude',
  ...over,
})
const proposal = {
  code: 'abcd1234',
  session_id: 'lead',
  created_at: Date.now(),
  group: '构建与性能',
  tasks: [
    task('next', '升级 Next', { repo_label: 'pollo', can_current: true }),
    task('icons', '图标拆分', { repo_label: 'pollo', can_current: true }),
    task('home', '首页提速', { repo_label: 'fe1', depends_on: ['next'] }),
  ],
  warnings: [
    { kind: 'files', keys: ['next', 'icons'], what: 'web/next.config.js' },
  ],
}

type Host = {
  sessions: Array<Record<string, unknown>>
  spawn_groups: Array<unknown>
  spawn_proposals: Array<unknown>
  writes: Array<Record<string, unknown>>
  refuse: string
}

async function openWith(
  browser: Browser,
  host: Host,
  path: string,
  width: number,
) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    locale: 'zh-CN',
  })
  await context.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url())
    const reply = (json: unknown) =>
      route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json })
    switch (pathname.replace('/api/v1/', '')) {
      case 'health':
        return reply({
          api_version: '1',
          instance_id: 'spawn-test',
          ready: true,
          capabilities: ['remote.read', 'remote.write'],
          observed_at: new Date().toISOString(),
        })
      case 'remote/sessions':
        return reply({ v: 1, ok: true, creating_jobs: [], ...host })
      case 'remote/session':
        return reply({
          ...host.sessions[0],
          start: 0,
          total: 1,
          span: 'full',
          messages: [{ role: 'user', text: '拆开并行' }],
        })
      case 'remote/agent.profiles':
        return reply({
          v: 1,
          ok: true,
          default: 'claude',
          profiles: [
            { id: 'claude', label: 'Claude', default: true },
            { id: 'codex', label: 'Codex' },
          ],
        })
      case 'remote/repos':
        return reply({
          v: 1,
          ok: true,
          repos: ['pollo', 'fe1'].map((label) => ({
            root: `/${label}`,
            label,
            agent_profile: 'claude',
          })),
        })
      case 'remote/session.new':
        host.writes.push(
          route.request().postDataJSON() as Record<string, unknown>,
        )
        return reply({ available: false, error: 'no checkout today' })
      case 'remote/session.inbox': {
        const { ids } = route.request().postDataJSON() as { ids: Array<string> }
        for (const item of host.sessions)
          if (ids.includes(String(item.id)))
            Object.assign(item, {
              status: 'idle',
              inbox: { in: false, handled_at: Date.now() },
            })
        return reply({
          ok: true,
          recycle: { pending: false, reason: 'in_use' },
        })
      }
      case 'remote/session.spawn': {
        const body = route.request().postDataJSON() as Record<string, unknown>
        host.writes.push(body)
        if (host.refuse) {
          const error = host.refuse
          host.refuse = ''
          return reply({ available: false, error })
        }
        host.spawn_proposals = []
        return reply({ ok: true })
      }
    }
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(`${base}/zh/console/sessions${path}`)
  await hydrated(page)
  return { context, page }
}

describe('Session groups on the web', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  const open = (host: Host, path: string, width: number) =>
    openWith(browser, host, path, width)
  const shot = async (page: Page, name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` })
  }
  const focused = (page: Page) =>
    page.evaluate(
      () =>
        document.activeElement
          ?.closest('[data-task]')
          ?.getAttribute('data-task') ?? '',
    )

  it('tick, edit and start a proposal without the mouse', async () => {
    const host: Host = {
      sessions: [row('lead', 'pollo')],
      spawn_groups: [],
      spawn_proposals: [proposal],
      writes: [],
      refuse: '',
    }
    // a phone first: an open task stays inside the narrow card
    const phone = await open(host, '/lead', 360)
    await phone.page.getByRole('button', { name: '修改「升级 Next」' }).click()
    await phone.page.getByLabel('目标').waitFor()
    expect(
      await phone.page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360)
    await shot(phone.page, 'proposal-phone')
    await phone.context.close()

    const { context, page } = await open(host, '/lead', 1280)
    const card = page.getByTestId('spawn-proposal')
    await card.waitFor({ timeout: 20_000 })
    await card.getByText('1 + 2 都会碰').waitFor()
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.keyboard.press('p')
    await expect.poll(() => focused(page)).toBe('next')
    const state = (key: string) =>
      card
        .locator(`[data-task=${key}] [role=checkbox]`)
        .getAttribute('aria-checked')
    // its dependent goes with it, and comes back by bringing it along
    await page.keyboard.press('Space')
    await expect.poll(() => state('next')).toBe('false')
    expect(await state('home')).toBe('false')
    await page.keyboard.press('Space')
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => focused(page)).toBe('icons')
    await page.keyboard.press('e')
    const goal = card.getByLabel('目标')
    await expect
      .poll(() => goal.evaluate((el) => el === document.activeElement))
      .toBe(true)
    expect(await goal.inputValue()).toBe('图标拆分的目标')
    await goal.fill('只拆首页图标')
    await shot(page, 'proposal-wide')
    await page.keyboard.press('Escape')
    await expect.poll(() => goal.count()).toBe(0)
    await expect.poll(() => focused(page)).toBe('icons')

    // a refusal stays on the card with everything as it was
    host.refuse = 'not enough memory'
    await page.keyboard.press('Control+Enter')
    await card.getByRole('alert').getByText('not enough memory').waitFor()
    await page.keyboard.press('p')
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => card.count()).toBe(0)
    expect(host.writes).toHaveLength(2)
    expect(host.writes[1]).toMatchObject({
      op: 'start',
      code: 'abcd1234',
      tasks: [{ key: 'next' }, { key: 'icons', goal: '只拆首页图标' }],
    })
    await context.close()
  }, 30_000)

  it('a group across repositories is one row with every member', async () => {
    const host: Host = {
      sessions: [
        row('升级', 'pollo', {
          status: 'waiting',
          waiting_kind: 'permission_prompt',
          last_prompt: '升级 Next',
          spawn_group: 'g-1',
          spawn_order: 1,
          worktree_description: '构建与性能',
        }),
        row('提速', 'fe1', {
          status: 'running',
          last_prompt: '首页提速',
          spawn_group: 'g-1',
          spawn_order: 2,
          worktree_description: '构建与性能',
        }),
      ],
      spawn_groups: [
        {
          id: 'g-1',
          name: '构建与性能',
          created_at: Date.now(),
          pending: [
            {
              key: 'icons',
              title: '图标拆分',
              repo_label: 'pollo',
              agent: 'codex',
              stage: 'starting',
            },
            {
              key: 'r2',
              title: '上传并发',
              repo_label: 'wezdeck',
              agent: 'claude',
              stage: 'failed',
              error: 'no checkout today',
            },
          ],
        },
      ],
      spawn_proposals: [],
      writes: [],
      refuse: '',
    }
    const { context, page } = await open(host, '', 390)
    const toggle = page.getByTestId('chat-group-toggle')
    await toggle.waitFor({ timeout: 20_000 })
    expect(await toggle.count()).toBe(1)
    const waiting = page.locator('[data-session=升级]')
    // the list's ordinary row: the dot says the state, the line the message
    await waiting.getByTestId('chat-status-dot').waitFor()
    expect(await waiting.getByTestId('chat-preview').textContent()).toBe(
      '升级 Next',
    )
    expect(
      await page
        .locator('[data-session=提速]')
        .getByTestId('chat-preview')
        .textContent(),
    ).toBe('首页提速')
    // the repository leads each member now, the agent as its corner mark
    expect(
      await waiting.getByTestId('repo-avatar').getAttribute('data-repo'),
    ).toBe('pollo')
    // and neither the row nor the open header repeats its name
    const other = page.locator('[data-session=提速]')
    expect(
      await other.getByTestId('repo-avatar').getAttribute('data-repo'),
    ).toBe('fe1')
    expect(await other.getByTestId('chat-place').count()).toBe(0)
    // (the leading pollo is the avatar's own lettering)
    expect(await page.getByTestId('spawn-member').first().textContent()).toBe(
      'pollo图标拆分创建中…',
    )
    expect(await toggle.getByTestId('chat-place').count()).toBe(0)
    expect(await page.getByTestId('spawn-member').count()).toBe(2)
    await shot(page, 'group-open')
    await page.getByRole('button', { name: '重新启动「上传并发」' }).focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(() => host.writes)
      .toEqual([
        expect.objectContaining({ op: 'retry', group: 'g-1', member: 'r2' }),
      ])
    await toggle.focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(() => page.getByTestId('group-progress').textContent())
      .toBe('1 等你确认 · 1 失败 · 1 进行中 · 1 创建中')
    await shot(page, 'group-folded')

    // 在此组新建会话: whichever repository is picked
    host.writes = []
    await toggle.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '在此组新建会话' }).click()
    const view = page.getByTestId('new-session-view')
    const repository = view.getByRole('combobox', { name: '仓库' })
    // the source session's repository first, and no longer the only one
    await expect.poll(() => repository.textContent()).toContain('pollo')
    await repository.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('option', { name: 'fe1' }).click()
    await expect.poll(() => repository.textContent()).toContain('fe1')
    await view.getByPlaceholder('要它做什么？').fill('首页提速')
    await shot(page, 'group-new-session')
    await view.getByRole('button', { name: '创建会话' }).click()
    await expect
      .poll(() => host.writes)
      .toEqual([
        expect.objectContaining({
          anchor_session_id: '升级',
          repo: '/fe1',
          prompt: '首页提速',
        }),
      ])
    // refused: the form is back with the pick and the message
    await view.getByText('no checkout today').waitFor()
    expect(await repository.textContent()).toContain('fe1')

    // 处理完 on a member: it leaves the group at once, and says what stays
    await page.goto(`${base}/zh/console/sessions`)
    await hydrated(page)
    if ((await toggle.getAttribute('aria-expanded')) === 'false')
      await toggle.click()
    await waiting.click({ button: 'right' })
    await page.getByTestId('inbox-archive').click()
    await page.getByText(/^已处理完。工作树还有别处在用/).waitFor()
    await waiting.waitFor({ state: 'detached' })
    expect(await toggle.count()).toBe(1)
    await page.getByTestId('handled-toggle').click()
    await page
      .locator('[data-list-section=handled] [data-session=升级]')
      .waitFor()
    await shot(page, 'group-member-handled')
    await context.close()
  })
})
