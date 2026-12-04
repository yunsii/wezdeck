// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-settle.ts web/src/features/chat-thread.tsx
// covers: web/src/features/chat-pending.tsx web/src/features/session-send-helpers.ts
// covers: web/src/features/chat-grow.tsx
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A queued message becoming the real one: the host drops the bubble from its
// outbox in the poll that brings the transcript line, but the line is
// revealed a moment later. The bubble used to go at once, leaving the thread
// without either — it shrank by the bubble and grew back, a jolt on every
// handoff (phone diag, 2026-12-01: chat-render pending 0 at shown 258 / 259,
// layout-shift dh −101). Its own stack: the relay reads transcripts from a
// fixture HOME so this test can append the line.
const platform = join(import.meta.dirname, '..', '..')
const state = mkdtempSync(join(tmpdir(), 'wd-handoff-'))
const home = mkdtempSync(join(tmpdir(), 'wd-handoff-home-'))
const tree = mkdtempSync(join(tmpdir(), 'wd-handoff-tree-'))
const socket = join(state, 'agent.sock')
const stack = join(platform, 'scripts/dev/remote-test-stack.sh')
const token = 'dev-client-token'
const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const transcript = join(
  home,
  '.claude',
  'projects',
  tree.replace(/[^A-Za-z0-9]/g, '-'),
  `${id}.jsonl`,
)
const text = '排队转正探针：这条消息交接时不能消失'

let browser: Browser
let base = ''
let port = 0

const run = (program: string, args: Array<string>, env?: NodeJS.ProcessEnv) =>
  execFileSync(program, args, { env: env ?? process.env })
    .toString()
    .trim()
const stackEnv = () => ({
  ...process.env,
  WEZDECK_TEST_STACK_DIR: state,
  WEZDECK_TEST_STACK_PORT: String(port),
})
const line = (role: 'user' | 'assistant', content: string) =>
  `${JSON.stringify({
    type: role,
    cwd: tree,
    timestamp: new Date().toISOString(),
    message:
      role === 'user'
        ? { role, content }
        : { role, content: [{ type: 'text', text: content }] },
  })}\n`

async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const available = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return available
}

async function approve(page: Page) {
  await page.goto(`${base}/zh/console/me/writing?remote=1#pair=${token}`)
  await page.locator('main[data-remote-mode]').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '申请授权' }).click()
  const command = page.locator('code', { hasText: '--approve' })
  await command.waitFor({ timeout: 20_000 })
  const device = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
  run(
    join(platform, 'scripts/dev/install-remote-relay.sh'),
    ['--approve', device ?? ''],
    { ...process.env, WEZDECK_REMOTE_DEVICES: join(state, 'devices.json') },
  )
  await page.getByRole('button', { name: '重新检查' }).click()
  await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })
}

describe('Queued message → real message', () => {
  beforeAll(async () => {
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    run(stack, ['start', '--home', home], stackEnv())
    mkdirSync(dirname(transcript), { recursive: true })
    // history taller than the screen, as on the phone: the page follows the
    // bottom. A short thread starts at the top (content-start, 2026-12-04),
    // where a growing reply carries what sits below it down — the layout
    // working, not the jolt this test guards.
    const history = Array.from(
      { length: 30 },
      (_, n) => `第 ${n + 1} 轮旧回复：一段足够长的历史，把线程撑过一屏。`,
    )
    writeFileSync(
      transcript,
      line('user', '先说点什么') +
        history.map((old) => line('assistant', old)).join('') +
        line('assistant', '好的，在做'),
    )
    // `cat` under the name claude: the pane runs an agent, input echoes
    const bin = join(state, 'bin')
    mkdirSync(bin)
    symlinkSync(run('which', ['cat']), join(bin, 'claude'))
    const pane = run('tmux', [
      '-S',
      socket,
      'new-session',
      '-d',
      '-P',
      '-F',
      '#{pane_id}',
      '-s',
      'handoff',
      '-c',
      tree,
      join(bin, 'claude'),
    ])
    writeFileSync(
      join(state, 'attention.json'),
      JSON.stringify({
        entries: {
          [id]: {
            session_id: id,
            status: 'running',
            agent_name: 'claude',
            tmux_socket: socket,
            tmux_session: 'handoff',
            tmux_pane: pane,
            ts: Date.now(),
            turn_started: Date.now(),
          },
        },
        recent: [],
      }),
    )
    browser = await chromium.launch()
  }, 120_000)

  afterAll(async () => {
    try {
      await browser.close()
    } catch {
      /* setup may have failed before launch */
    }
    try {
      run(stack, ['stop'], stackEnv())
    } catch {
      /* cleanup */
    }
    try {
      run('tmux', ['-S', socket, 'kill-server'])
    } catch {
      /* cleanup */
    }
    for (const dir of [state, home, tree])
      rmSync(dir, { recursive: true, force: true })
  })

  it('the bubble stays until its message shows — never neither, never both', async () => {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      locale: 'zh-CN',
    })
    try {
      const page = await context.newPage()
      await approve(page)
      await page.goto(`${base}/zh/console/sessions/${id}`)
      // in the thread: the session row's preview (chat-preview) shows the
      // agent's newest line too
      const thread = page.getByTestId('session-thread-scroll')
      await thread.getByText('好的，在做').waitFor({ timeout: 20_000 })
      // the history laid out past one screen (it lands in batches)
      await expect
        .poll(() =>
          thread.evaluate((node) => {
            const sc = node.closest<HTMLElement>('.overflow-y-auto')
            return sc ? sc.scrollHeight - sc.clientHeight : 0
          }),
        )
        .toBeGreaterThan(400)
      await page.getByLabel('发给 Agent 的消息').fill(text)
      await page.getByRole('button', { name: '发送', exact: true }).click()
      const bubble = page.locator('[data-pending]', { hasText: text })
      await bubble.waitFor({ timeout: 10_000 })
      // every DOM change from here: is the queued bubble there, the real one?
      await page.evaluate((probe) => {
        const states: Array<string> = []
        const read = () => {
          const queued = [...document.querySelectorAll('[data-pending]')].some(
            (el) => el.textContent.includes(probe),
          )
          const real = [...document.querySelectorAll('[data-role=user]')].some(
            (el) => el.textContent.includes(probe),
          )
          const now = `${queued ? 'Q' : '-'}${real ? 'R' : '-'}`
          if (states.at(-1) !== now) states.push(now)
        }
        read()
        new MutationObserver(read).observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
        })
        ;(window as unknown as { __handoff: Array<string> }).__handoff = states
        // where each painted frame shows the bubble (q) or its message (r):
        // read in a task posted from rAF, after that frame's layout,
        // ResizeObserver corrections and paint
        const tops: Array<{ q?: number; r?: number }> = []
        const top = (selector: string) => {
          const el = [...document.querySelectorAll(selector)].find((node) =>
            node.textContent.includes(probe),
          )
          return el ? Math.round(el.getBoundingClientRect().top) : undefined
        }
        const channel = new MessageChannel()
        channel.port1.onmessage = () => {
          tops.push({ q: top('[data-pending]'), r: top('[data-role=user]') })
          requestAnimationFrame(() => channel.port2.postMessage(0))
        }
        requestAnimationFrame(() => channel.port2.postMessage(0))
        ;(window as unknown as { __tops: typeof tops }).__tops = tops
      }, text)
      // the host has it (the bubble shows at once, before the write): only
      // then does the agent take it, its line landing in the transcript
      await expect
        .poll(
          () => {
            try {
              return readFileSync(join(state, 'sent-messages.json'), 'utf8')
            } catch {
              return ''
            }
          },
          { timeout: 10_000 },
        )
        .toContain(text)
      // as on the phone: the agent's long reply is still unfolding when the
      // line arrives, so the line waits behind it (revealed one at a time)
      // while the host already dropped the bubble from its outbox
      const reply = Array.from(
        { length: 40 },
        (_, n) => `第 ${n + 1} 段：回复还在逐字展开，用户消息排在它后面。`,
      ).join('\n\n')
      appendFileSync(transcript, line('assistant', reply))
      await thread.getByText('第 1 段').waitFor({ timeout: 15_000 })
      appendFileSync(transcript, line('user', text))
      await page
        .locator('[data-role=user]', { hasText: text })
        .waitFor({ timeout: 30_000 })
      appendFileSync(transcript, line('assistant', '收到'))
      await thread.getByText('收到').waitFor({ timeout: 15_000 })
      await page.waitForTimeout(1_500)
      const states = await page.evaluate(
        () => (window as unknown as { __handoff: Array<string> }).__handoff,
      )
      // Q- (queued) straight to -R (real), never -- (neither) in between
      expect(states).toEqual(['Q-', '-R'])
      // and on screen it holds still: the reply growing above the bubble
      // pushed it under the easing box's clip and carried it back (24 px for
      // 730 ms per tool call, phone + ego, 2026-12-02); the message then
      // takes the bubble's place, not a spot 77 px lower to slide up from
      const tops = await page.evaluate(
        () =>
          (window as unknown as { __tops: Array<{ q?: number; r?: number }> })
            .__tops,
      )
      const queued = tops.filter((f) => f.q !== undefined).map((f) => f.q!)
      const settled = tops.find((f) => f.q === undefined && f.r !== undefined)
      const detail = JSON.stringify({ queued, settled })
      // Open question #56 (docs/diagnostics.md): now and then a lone frame
      // shows a reply's new line under the bubble before the follow catches
      // up the next frame. Lone frames, a line at most, pass; anything that
      // lasts or is larger is the jolt this guards.
      const rest = queued.at(-1)!
      const off = queued.map((q) => Math.abs(q - rest) > 8)
      const lasting = off.filter(
        (o, i) =>
          o && (off[i - 1] || off[i + 1] || Math.abs(queued[i] - rest) > 30),
      )
      expect(lasting.length, detail).toBe(0)
      expect(
        Math.abs(settled!.r! - queued.at(-1)!),
        detail,
      ).toBeLessThanOrEqual(8)
      expect(await bubble.count()).toBe(0)
    } finally {
      await context.close()
    }
  }, 90_000)
})
