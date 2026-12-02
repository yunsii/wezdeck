// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-delete.tsx web/src/features/session-delete-state.ts native/wezdeck-host/session_group.go native/wezdeck-host/session_close_reclaim.go
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const platform = join(import.meta.dirname, '..', '..')
const state = mkdtempSync(join(tmpdir(), 'wd-discard-stack-'))
const home = mkdtempSync(join(tmpdir(), 'wd-discard-home-'))
const repo = mkdtempSync(join(tmpdir(), 'wd-discard-repo-'))
const treesRoot = join(dirname(repo), '.worktrees', basename(repo))
const socket = join(state, 'agent.sock')
const stack = join(platform, 'scripts/dev/remote-test-stack.sh')
const token = 'dev-client-token'
const ids = {
  keep: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  remove: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
}

let browser: Browser
let base = ''
let port = 0

function run(program: string, args: string[], env?: NodeJS.ProcessEnv) {
  return execFileSync(program, args, { env: env ?? process.env })
    .toString()
    .trim()
}

function git(...args: string[]) {
  return run('git', ['-C', repo, ...args])
}

async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const available = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return available
}

function addSession(name: 'keep' | 'remove') {
  const slug = `session-${name === 'keep' ? '0123456789abcdef' : 'fedcba9876543210'}`
  const tree = join(treesRoot, slug)
  git('worktree', 'add', '-qb', `dev/${slug}`, tree)
  writeFileSync(join(tree, 'local.txt'), name)
  const project = tree.replace(/[^A-Za-z0-9]/g, '-')
  const transcript = join(
    home,
    '.claude',
    'projects',
    project,
    `${ids[name]}.jsonl`,
  )
  mkdirSync(dirname(transcript), { recursive: true })
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'user', cwd: tree, message: { content: name } })}\n`,
  )
  const pane = run('tmux', [
    '-S',
    socket,
    'new-session',
    '-d',
    '-P',
    '-F',
    '#{pane_id}',
    '-s',
    name,
    '-c',
    tree,
    join(repo, 'bin', 'claude'),
    '600',
  ])
  return { tree, transcript, pane }
}

async function approve(page: Page) {
  await page.goto(`${base}/zh/console/me/writing?remote=1#pair=${token}`)
  await page.locator('main[data-remote-mode]').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '申请授权' }).click()
  const command = page.locator('code', { hasText: '--approve' })
  await command.waitFor({ timeout: 20_000 })
  const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
  run(
    join(platform, 'scripts/dev/install-remote-relay.sh'),
    ['--approve', id ?? ''],
    {
      ...process.env,
      WEZDECK_REMOTE_DEVICES: join(state, 'devices.json'),
    },
  )
  await page.getByRole('button', { name: '重新检查' }).click()
  await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })
}

async function openDelete(page: Page, id: string) {
  await page.goto(`${base}/zh/console/sessions/${id}`)
  await page.getByTestId('session-title').click()
  await page
    .getByTestId('session-info')
    .getByRole('button', { name: '归档会话' })
    .click()
  await expect
    .poll(() => page.getByTestId('session-info').isVisible())
    .toBe(false)
  const first = page
    .getByTestId('session-delete-confirm')
    .getByRole('button', { name: '归档会话' })
  await first.click()
  await expect
    .poll(() => page.getByTestId('session-delete-confirm').isVisible(), {
      timeout: 500,
    })
    .toBe(false)
  await expect
    .poll(() => page.locator(`[data-session="${id}"]`).isVisible(), {
      timeout: 500,
    })
    .toBe(false)
  return page.getByTestId('session-discard-confirm')
}

describe('Archive with worktree decision', () => {
  let keep: ReturnType<typeof addSession>
  let remove: ReturnType<typeof addSession>

  beforeAll(async () => {
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    const slowIdle = join(state, 'slow-idle')
    writeFileSync(
      slowIdle,
      '#!/bin/bash\n[[ "$1" == idle ]] && sleep 1\nexec "' +
        join(platform, 'scripts/runtime/worktree/worktree-task') +
        '" "$@"\n',
    )
    chmodSync(slowIdle, 0o755)
    run(stack, ['start', '--home', home], {
      ...process.env,
      WEZDECK_TEST_STACK_DIR: state,
      WEZDECK_TEST_STACK_PORT: String(port),
      WEZDECK_WORKTREE_TASK_CMD: slowIdle,
    })
    git('init', '-qb', 'main')
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    )
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    mkdirSync(join(repo, 'bin'))
    symlinkSync(run('which', ['sleep']), join(repo, 'bin', 'claude'))
    keep = addSession('keep')
    remove = addSession('remove')
    writeFileSync(
      join(state, 'attention.json'),
      JSON.stringify({
        entries: Object.fromEntries(
          (['keep', 'remove'] as const).map((name) => [
            ids[name],
            {
              session_id: ids[name],
              status: 'idle',
              agent_name: 'claude',
              tmux_socket: socket,
              tmux_session: name,
              tmux_pane: name === 'keep' ? keep.pane : remove.pane,
              ts: Date.now(),
            },
          ]),
        ),
        recent: [],
      }),
    )
    browser = await chromium.launch()
  }, 60_000)

  afterAll(async () => {
    try {
      await browser.close()
    } catch {
      /* setup may have failed before launch */
    }
    try {
      run(stack, ['stop'], {
        ...process.env,
        WEZDECK_TEST_STACK_DIR: state,
        WEZDECK_TEST_STACK_PORT: String(port),
      })
    } catch {
      /* cleanup */
    }
    try {
      run('tmux', ['-S', socket, 'kill-server'])
    } catch {
      /* cleanup */
    }
    // an agent started under this HOME can still be writing (Codex clones
    // its plugins into .codex/.tmp) while the tree goes: ENOTEMPTY failed
    // the whole suite after its tests had passed. rmSync retries those.
    const gone = {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    }
    rmSync(state, gone)
    rmSync(home, gone)
    rmSync(repo, gone)
    rmSync(treesRoot, gone)
  })

  it('keeps the Agent alive until the second choice and preserves a retained checkout', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    try {
      const page = await context.newPage()
      await approve(page)
      const sheet = await openDelete(page, ids.keep)
      await sheet.waitFor()
      const cancel = await sheet
        .getByRole('button', { name: '取消' })
        .boundingBox()
      const retain = await sheet
        .getByRole('button', { name: '保留工作树' })
        .boundingBox()
      const removeButton = await sheet
        .getByRole('button', { name: '移除工作树' })
        .boundingBox()
      expect(cancel && retain && removeButton).toBeTruthy()
      const width = page.viewportSize()?.width ?? 390
      expect(
        [cancel!, retain!, removeButton!].every(
          (box) => box.x >= 0 && box.x + box.width <= width,
        ),
      ).toBe(true)
      expect(removeButton!.y + removeButton!.height).toBeLessThanOrEqual(
        retain!.y,
      )
      expect(retain!.y + retain!.height).toBeLessThanOrEqual(cancel!.y)
      expect(
        run('tmux', [
          '-S',
          socket,
          'display-message',
          '-p',
          '-t',
          keep.pane,
          '#{pane_id}',
        ]),
      ).toBe(keep.pane)
      await sheet.getByRole('button', { name: '保留工作树' }).click()
      await expect
        .poll(() =>
          existsSync(join(state, 'attention.json.closed-sessions', ids.keep)),
        )
        .toBe(true)
      expect(existsSync(join(keep.tree, 'local.txt'))).toBe(true)
    } finally {
      await context.close()
    }
  }, 45_000)

  it('removes a checkout only after the second choice and keeps its branch and transcript', async () => {
    const context = await browser.newContext({ locale: 'zh-CN' })
    try {
      const page = await context.newPage()
      await approve(page)
      const sheet = await openDelete(page, ids.remove)
      await sheet.waitFor()
      expect(existsSync(remove.tree)).toBe(true)
      expect(await page.locator(`[data-session="${ids.remove}"]`).count()).toBe(
        1,
      )
      await sheet.getByRole('button', { name: '移除工作树' }).click()
      // Move away while the archive is still running (the idle check sleeps
      // 1 s): once it settles, the page must stay where the user went.
      await page
        .getByRole('link', { name: '我的', exact: true })
        .first()
        .click()
      await page.waitForURL('**/console/me**')
      try {
        await expect
          .poll(() => existsSync(remove.tree), { timeout: 20_000 })
          .toBe(false)
      } catch {
        const relayLog = join(state, 'relaylog', 'relay.log')
        const recent = existsSync(relayLog)
          ? readFileSync(relayLog, 'utf8')
              .split('\n')
              .filter(
                (line) =>
                  line.includes('event=session_delete') ||
                  line.includes('action="session.delete"'),
              )
              .slice(-12)
              .join('\n')
          : 'relay log missing'
        const ui = await page.evaluate(() => ({
          url: location.href,
          sheet: Boolean(
            document.querySelector('[data-testid="session-discard-confirm"]'),
          ),
          buttons: Array.from(
            document.querySelectorAll(
              '[data-testid="session-discard-confirm"] button',
            ),
          ).map((button) => ({
            text: button.textContent,
            disabled: (button as HTMLButtonElement).disabled,
          })),
          text: document.body.innerText.slice(-350),
        }))
        throw new Error(
          `worktree retained after confirmation: ${JSON.stringify(ui)}\n${recent}`,
        )
      }
      expect(
        git('show-ref', '--verify', 'refs/heads/dev/session-fedcba9876543210'),
      ).toBeTruthy()
      expect(existsSync(remove.transcript)).toBe(true)
      await page.getByText('会话已归档').first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(300)
      expect(new URL(page.url()).pathname).toMatch(/\/console\/me/)
    } finally {
      await context.close()
    }
  }, 45_000)
})
