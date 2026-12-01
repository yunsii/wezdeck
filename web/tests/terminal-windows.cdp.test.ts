// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/terminal-windows.tsx web/src/features/session-list.tsx
// covers: native/wezdeck-host/windows.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const repo = join(import.meta.dirname, '..', '..')

describe.runIf(attention && devicesFile)('Terminal windows', () => {
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-windows-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args])
      .toString()
      .trim()
  let browser: Awaited<ReturnType<typeof chromium.launch>>
  let shellWindow = ''
  let agentWindow = ''

  beforeAll(async () => {
    tmux(
      'new-session',
      '-d',
      '-s',
      'wezterm_windows_test',
      '-c',
      repo,
      'bash',
      '-l',
    )
    tmux(
      'set-option',
      '-t',
      'wezterm_windows_test',
      '@wezterm_session_role',
      'managed',
    )
    const agentPane = tmux(
      'display-message',
      '-p',
      '-t',
      'wezterm_windows_test',
      '#{pane_id}',
    )
    agentWindow = tmux('display-message', '-p', '-t', agentPane, '#{window_id}')
    tmux(
      'set-option',
      '-p',
      '-t',
      agentPane,
      '@wezterm_pane_role',
      'agent-cli:claude',
    )
    shellWindow = tmux(
      'new-window',
      '-d',
      '-P',
      '-F',
      '#{window_id}',
      '-t',
      'wezterm_windows_test:',
      '-c',
      repo,
      'bash',
      '-l',
    )
    tmux('rename-window', '-t', shellWindow, 'Notes')
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          'windows-agent': {
            session_id: 'windows-agent',
            tmux_socket: socket,
            tmux_session: 'wezterm_windows_test',
            tmux_pane: agentPane,
            status: 'done',
            agent_name: 'claude',
            ts: Date.now(),
          },
        },
      }),
    )
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    tmux('kill-server')
  })

  it('lists shell windows and manages them without exposing Agent close', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(base + '/zh/console/me/writing?remote=1#pair=' + token)
    await page.getByRole('button', { name: '申请授权' }).click()
    const command = page.locator('code', { hasText: '--approve' })
    await command.waitFor({ timeout: 20_000 })
    const deviceId = ((await command.textContent()) ?? '')
      .trim()
      .split(' ')
      .at(-1)
    execFileSync(
      join(repo, 'scripts/dev/install-remote-relay.sh'),
      ['--approve', deviceId ?? ''],
      { env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile } },
    )
    await page.getByRole('button', { name: '重新检查' }).click()
    await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })
    await page.goto(base + '/zh/console/sessions?remote=1')
    await page.getByTestId('terminal-windows-button').click()
    const sheet = page.getByTestId('terminal-windows-sheet')
    await sheet.waitFor()
    const shell = sheet.locator(
      '[data-socket="' + socket + '"][data-window="' + shellWindow + '"]',
    )
    await shell.waitFor()
    const sheetOverflow = () =>
      sheet.evaluate((element) => {
        const scroll = element.lastElementChild
        return scroll ? scroll.scrollWidth - scroll.clientWidth : -1
      })
    expect(await sheetOverflow()).toBeLessThanOrEqual(1)
    expect(await shell.innerText()).toContain('Notes')
    const agent = sheet.locator(
      '[data-socket="' + socket + '"][data-window="' + agentWindow + '"]',
    )
    const actionPositions = async (row: typeof shell) =>
      Promise.all(
        (await row.locator('button').all()).map(async (button) =>
          Math.round((await button.boundingBox())?.x ?? -1),
        ),
      )
    expect(await shell.locator('button').count()).toBe(5)
    expect(await agent.locator('button').count()).toBe(5)
    expect(await actionPositions(agent)).toEqual(await actionPositions(shell))
    expect(
      await agent.getByRole('button', { name: /关闭窗口/ }).isDisabled(),
    ).toBe(true)
    expect(
      await shell.getByRole('button', { name: '关闭窗口' }).isEnabled(),
    ).toBe(true)
    expect(
      await shell.getByRole('button', { name: /打开会话/ }).isDisabled(),
    ).toBe(true)
    expect(
      await shell.getByRole('button', { name: /在终端中打开/ }).isDisabled(),
    ).toBe(true)
    page.once('dialog', (dialog) => void dialog.accept('Notes 2'))
    await shell.getByRole('button', { name: '重命名窗口' }).click()
    await expect.poll(() => shell.innerText()).toContain('Notes 2')
    await shell.getByRole('button', { name: '新建 shell 窗口' }).click()
    await expect
      .poll(
        () =>
          tmux(
            'list-windows',
            '-t',
            'wezterm_windows_test',
            '-F',
            '#{window_id}',
          ).split('\n').length,
      )
      .toBe(3)
    page.once('dialog', (dialog) => void dialog.accept())
    await shell.getByRole('button', { name: '关闭窗口' }).click()
    await expect
      .poll(() =>
        tmux(
          'list-windows',
          '-t',
          'wezterm_windows_test',
          '-F',
          '#{window_id}',
        ),
      )
      .not.toContain(shellWindow)
    await page.setViewportSize({ width: 320, height: 740 })
    expect(await sheetOverflow()).toBeLessThanOrEqual(1)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.setViewportSize({ width: 1280, height: 800 })
    expect(await sheetOverflow()).toBeLessThanOrEqual(1)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.keyboard.press('Escape')
    await expect.poll(() => sheet.isVisible()).toBe(false)
    await context.close()
  }, 60_000)
})
