// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-new.tsx
import { chromium } from '@playwright/test'
import { expect, it } from 'vitest'

import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('keeps the chosen session and does not replay a handled new-session request', async () => {
  const browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
  })
  let releaseResponse: (() => void) | undefined
  let requestStarted: (() => void) | undefined
  const held = new Promise<void>((resolve) => {
    releaseResponse = resolve
  })
  const started = new Promise<void>((resolve) => {
    requestStarted = resolve
  })
  try {
    await context.route('http://127.0.0.1:35791/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      const headers = {
        'access-control-allow-origin': base,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-private-network': 'true',
      }
      const reply = (json: unknown) => route.fulfill({ headers, json })
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers })
      if (path === '/api/v1/health')
        return reply({
          api_version: 'v1',
          instance_id: 'test',
          ready: true,
          capabilities: ['remote.read', 'remote.write'],
          observed_at: new Date().toISOString(),
        })
      if (path === '/api/v1/remote/repos')
        return reply({ repos: [{ root: '/fixture/repo', label: 'repo' }] })
      if (path === '/api/v1/remote/agent.profiles')
        return reply({
          default: 'codex',
          profiles: [{ id: 'codex', label: 'Codex', default: true }],
        })
      if (path === '/api/v1/remote/sessions')
        return reply({
          sessions: [
            {
              id: 'other',
              title: '其他会话',
              name: 'codex',
              agent: 'codex',
              status: 'running',
              window: 'other',
              branch: 'main',
              cwd: '/fixture/repo',
              repo_root: '/fixture/repo',
              worktree: '/fixture/repo',
              repo: 'repo',
              ts: Date.now(),
              pane_index: 1,
              last_prompt: '',
              transcript: true,
              desk_idle_s: 60,
            },
          ],
        })
      if (path === '/api/v1/remote/session.new') {
        requestStarted?.()
        await held
        return reply({ job: 'held-job' })
      }
      return reply({})
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/sessions/new`)
    await hydrated(page)
    const view = page.getByTestId('new-session-view')
    await view.getByPlaceholder('要它做什么？').fill('创建新会话')
    await view.getByRole('button', { name: '创建会话' }).click()
    await started
    await page.locator('a[href$="/console/sessions/other"]').first().click()
    await page.waitForURL('**/console/sessions/other')
    releaseResponse?.()
    await page.waitForTimeout(300)
    expect(page.url()).toContain('/console/sessions/other')

    // A repository-menu request is one-shot. Remounting the session list must
    // not replay it and reopen 新会话 after the user returns from another tab.
    await page.getByTestId('repo-links-button').click({ button: 'right' })
    await page
      .getByTestId('repo-context-menu')
      .getByRole('menuitem', { name: '新会话' })
      .click()
    await page.waitForURL('**/console/sessions/new')
    await page.getByRole('link', { name: '我的', exact: true }).first().click()
    await page.waitForURL(/\/console\/me$/)
    await page.getByRole('link', { name: '会话', exact: true }).first().click()
    await page.waitForURL('**/console/sessions/other')
    await page.waitForTimeout(300)
    expect(page.url()).toMatch(/\/console\/sessions\/other$/)
  } finally {
    releaseResponse?.()
    await context.close()
    await browser.close()
  }
}, 45_000)
