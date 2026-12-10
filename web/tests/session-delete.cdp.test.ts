// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-delete.tsx web/src/features/session-delete-state.ts
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { showHandled } from './list-fold'
import {
  finishSessionLifecycleFrames,
  startSessionLifecycleFrames,
} from './session-lifecycle-frames'
import { hydrated } from './hydrated'

// Archive confirmation sheet button layout: full-width stacked on phones
// (action above a bordered Cancel key, >= 44px touch targets) and
// right-aligned side-by-side on desktop dialogs.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const repo = join(import.meta.dirname, '..', '..')

function deleteFixture() {
  let browser: Browser
  const socketDir = mkdtempSync(join(tmpdir(), 'wd-del-'))
  const socket = join(socketDir, 'sock')
  const cleanRepo = mkdtempSync(join(tmpdir(), 'wd-del-repo-'))
  const dirtyTree = join(socketDir, 'dirty-tree')
  const runId = Date.now().toString(36)
  const layoutId = `delete-layout-${runId}`
  const liveId = `delete-live-${runId}`
  const dirtyId = `delete-dirty-${runId}`
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args])
      .toString()
      .trim()

  const setup = async () => {
    tmux('new-session', '-d', '-s', 'del1', '-x', '100', '-y', '20', 'cat')
    execFileSync('git', ['init', '-q', cleanRepo])
    execFileSync('git', [
      '-C',
      cleanRepo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-qm',
      'fixture',
      '--allow-empty',
    ])
    execFileSync('git', [
      '-C',
      cleanRepo,
      'worktree',
      'add',
      '-qb',
      'dev/delete-test',
      dirtyTree,
    ])
    writeFileSync(join(dirtyTree, 'unsaved.txt'), 'keep me')
    const bin = join(cleanRepo, 'bin')
    mkdirSync(bin)
    symlinkSync(
      execFileSync('which', ['sleep']).toString().trim(),
      join(bin, 'claude'),
    )
    tmux(
      'new-session',
      '-d',
      '-s',
      'del2',
      '-c',
      cleanRepo,
      '-x',
      '100',
      '-y',
      '20',
      `${join(bin, 'claude')} 600`,
    )
    tmux(
      'new-session',
      '-d',
      '-s',
      'del3',
      '-c',
      dirtyTree,
      '-x',
      '100',
      '-y',
      '20',
      `${join(bin, 'claude')} 600`,
    )
    const dirtyEntry = {
      session_id: dirtyId,
      tmux_socket: socket,
      tmux_session: 'del3',
      tmux_pane: tmux('display-message', '-p', '-t', 'del3', '#{pane_id}'),
      status: 'idle',
      agent_name: 'claude',
      ts: Date.now() - 60_000,
    }
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          [layoutId]: {
            session_id: layoutId,
            tmux_socket: socket,
            tmux_session: 'del1',
            tmux_pane: tmux(
              'display-message',
              '-p',
              '-t',
              'del1',
              '#{pane_id}',
            ),
            status: 'idle',
            agent_name: 'codex',
            tmux_window_name: layoutId,
            ts: Date.now(),
          },
          [liveId]: {
            session_id: liveId,
            tmux_socket: socket,
            tmux_session: 'del2',
            tmux_pane: tmux(
              'display-message',
              '-p',
              '-t',
              'del2',
              '#{pane_id}',
            ),
            status: 'idle',
            agent_name: 'claude',
            ts: Date.now(),
          },
          [dirtyId]: dirtyEntry,
        },
      }),
    )
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    browser = await chromium.launch()
  }

  const cleanup = async () => {
    await browser.close()
    tmux('kill-server')
    rmSync(socketDir, { recursive: true, force: true })
    rmSync(cleanRepo, { recursive: true, force: true })
  }

  return {
    setup,
    cleanup,
    tmux,
    layoutId,
    liveId,
    dirtyId,
    dirtyTree,
    getBrowser: () => browser,
  }
}

describe.runIf(attention && devicesFile)('Session delete sheet layout', () => {
  const {
    setup,
    cleanup,
    tmux,
    layoutId,
    liveId,
    dirtyId,
    dirtyTree,
    getBrowser,
  } = deleteFixture()
  beforeAll(setup)
  afterAll(cleanup)

  const approve = async (page: Page) => {
    await page.goto(`${base}/zh/console/me/writing?remote=1#pair=${token}`)
    await page.locator('main[data-remote-mode]').waitFor({ timeout: 20_000 })
    await page.getByRole('button', { name: '申请授权' }).click()
    const command = page.locator('code', { hasText: '--approve' })
    await command.waitFor({ timeout: 20_000 })
    const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
    execFileSync(
      join(repo, 'scripts/dev/install-remote-relay.sh'),
      ['--approve', id ?? ''],
      { env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile } },
    )
    await page.getByRole('button', { name: '重新检查' }).click()
    await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })
  }

  const approveAndOpenDeleteSheet = async (page: Page, session = layoutId) => {
    await approve(page)
    await page.goto(`${base}/zh/console/sessions/${session}`)
    await page.getByTestId('session-title').click()
    const info = page.getByTestId('session-info')
    await info.waitFor({ timeout: 15_000 })
    // Technical details stay folded by default so the sheet opens clean
    const techTrigger = info
      .getByTestId('session-tech-details')
      .getByRole('button')
    expect(await techTrigger.getAttribute('aria-expanded')).toBe('false')
    await info.getByRole('button', { name: '归档会话' }).click()
    const sheet = page.getByTestId('session-delete-confirm')
    await sheet.waitFor({ timeout: 15_000 })
    await sheet.evaluate((el) =>
      Promise.allSettled(el.getAnimations().map((a) => a.finished)),
    )
    return sheet
  }

  it('phone: stacks full-width action above a bordered Cancel button', async () => {
    const context = await getBrowser().newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await showHandled(page)
    const sheet = await approveAndOpenDeleteSheet(page)
    const cancel = sheet.getByRole('button', { name: '取消' })
    const confirm = sheet.getByRole('button', { name: '归档会话' })
    const [sheetBox, cancelBox, confirmBox] = await Promise.all([
      sheet.boundingBox(),
      cancel.boundingBox(),
      confirm.boundingBox(),
    ])
    expect(sheetBox && cancelBox && confirmBox).toBeTruthy()
    expect(confirmBox!.width).toBeGreaterThanOrEqual(sheetBox!.width - 40)
    expect(cancelBox!.width).toBeGreaterThanOrEqual(sheetBox!.width - 40)
    expect(Math.abs(confirmBox!.width - cancelBox!.width)).toBeLessThanOrEqual(
      2,
    )
    expect(Math.abs(confirmBox!.x - cancelBox!.x)).toBeLessThanOrEqual(2)
    expect(confirmBox!.height).toBeGreaterThanOrEqual(44)
    expect(cancelBox!.height).toBeGreaterThanOrEqual(44)
    // action above Cancel on mobile bottom sheets
    expect(confirmBox!.y + confirmBox!.height).toBeLessThan(cancelBox!.y)
    const cancelBorder = await cancel.evaluate(
      (el) => getComputedStyle(el).borderTopWidth,
    )
    expect(parseFloat(cancelBorder)).toBeGreaterThan(0)
    await context.close()
  })

  it('desktop: aligns Cancel left of the confirm action in one row', async () => {
    const context = await getBrowser().newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await showHandled(page)
    const sheet = await approveAndOpenDeleteSheet(page)
    const cancel = sheet.getByRole('button', { name: '取消' })
    const confirm = sheet.getByRole('button', { name: '归档会话' })
    const [cancelBox, confirmBox] = await Promise.all([
      cancel.boundingBox(),
      confirm.boundingBox(),
    ])
    expect(cancelBox && confirmBox).toBeTruthy()
    expect(Math.abs(cancelBox!.y - confirmBox!.y)).toBeLessThanOrEqual(2)
    expect(cancelBox!.x + cancelBox!.width).toBeLessThan(confirmBox!.x)
    expect(cancelBox!.height).toBeGreaterThanOrEqual(44)
    expect(confirmBox!.height).toBeGreaterThanOrEqual(44)
    await context.close()
  })

  it('phone: every session row menu action has a prefix icon', async () => {
    const context = await getBrowser().newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await showHandled(page)
    const sheet = await approveAndOpenDeleteSheet(page)
    await sheet.getByRole('button', { name: '取消' }).click()
    await page.goto(`${base}/zh/console/sessions`)
    await page.locator(`[data-session="${layoutId}"]`).waitFor()
    await hydrated(page)
    await page
      .getByTestId('chat-row-menu')
      .filter({ has: page.locator(`[data-session="${layoutId}"]`) })
      .click({ button: 'right' })
    const items = page
      .getByTestId('chat-row-context-menu')
      .getByRole('menuitem')
    await expect.poll(() => items.count()).toBeGreaterThan(1)
    const icons = await items.evaluateAll((rows) =>
      rows.map((row) => row.querySelectorAll(':scope > svg').length),
    )
    expect(icons.every((count) => count === 1)).toBe(true)
    await context.close()
  })

  it('deletes the agent and settles on a remaining session without a blank frame', async () => {
    const context = await getBrowser().newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await showHandled(page)
    const sheet = await approveAndOpenDeleteSheet(page, liveId)
    const pane = tmux('display-message', '-p', '-t', 'del2', '#{pane_id}')
    await startSessionLifecycleFrames(page)
    await sheet.getByRole('button', { name: '归档会话' }).click()
    await page.waitForURL(`**/console/sessions/${layoutId}`, {
      timeout: 20_000,
    })
    await page.getByTestId('session-header').waitFor()
    await expect
      .poll(() => page.locator(`[data-session="${liveId}"]`).count())
      .toBe(0)
    await expect
      .poll(() =>
        tmux('list-panes', '-a', '-F', '#{pane_id}').split('\n').includes(pane),
      )
      .toBe(false)
    expect(await finishSessionLifecycleFrames(page)).toEqual([])
    await context.close()
  }, 45_000)

  it('archives a dirty session and preserves its worktree', async () => {
    const context = await getBrowser().newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    try {
      const page = await context.newPage()
      await showHandled(page)
      await approve(page)
      await page.goto(`${base}/zh/console/sessions`)
      const row = page.locator(`[data-session="${dirtyId}"]`)
      await row.waitFor()
      await hydrated(page)
      const rowOrder = () =>
        page
          .locator('[data-session]')
          .evaluateAll((rows) =>
            rows.map((item) => item.getAttribute('data-session')),
          )
      const before = await rowOrder()
      await page
        .getByTestId('chat-row-menu')
        .filter({ has: row })
        .click({ button: 'right' })
      await page
        .getByTestId('chat-row-context-menu')
        .getByRole('menuitem', {
          name: '归档会话',
        })
        .click()
      const sheet = page.getByTestId('session-delete-confirm')
      await sheet.getByRole('button', { name: '归档会话' }).click()
      await expect.poll(() => row.count()).toBe(0)
      expect(await rowOrder()).toEqual(before.filter((id) => id !== dirtyId))
      expect(() => tmux('has-session', '-t', 'del3')).toThrow()
      expect(
        execFileSync('cat', [join(dirtyTree, 'unsaved.txt')]).toString(),
      ).toBe('keep me')
    } finally {
      await context.close()
    }
  }, 45_000)
})
