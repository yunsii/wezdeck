// tier: scenario — runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: native/wezdeck-host/session_watch.go web/src/lib/session-push.ts
// covers: web/src/features/session-detail-read.ts
// covers: native/wezdeck-host/claude_stream.go web/src/features/chat-stream.ts
// covers: web/src/features/chat-streaming-reply.ts web/src/features/session-activity-line.tsx
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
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

// A line the agent writes reaches the open page at once: the host watches
// the transcript a page reads and pushes `session.changed` (session_watch.go)
// instead of the page finding it on its next poll — 2.5 s apart while the
// session is idle, so four lines all under 900 ms by polling alone is a
// ~2 % chance. Its own stack: the relay reads transcripts from a fixture
// HOME so this test can append to one.
const platform = join(import.meta.dirname, '..', '..')
const state = mkdtempSync(join(tmpdir(), 'wd-push-'))
const home = mkdtempSync(join(tmpdir(), 'wd-push-home-'))
const tree = mkdtempSync(join(tmpdir(), 'wd-push-tree-'))
const socket = join(state, 'agent.sock')
const stack = join(platform, 'scripts/dev/remote-test-stack.sh')
const token = 'dev-client-token'
const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const transcript = join(
  home,
  '.claude',
  'projects',
  tree.replace(/[^A-Za-z0-9]/g, '-'),
  `${id}.jsonl`,
)

let browser: Browser
let base = ''
let port = 0
let pane = ''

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

function seed(status: 'idle' | 'running') {
  writeFileSync(
    join(state, 'attention.json'),
    JSON.stringify({
      entries: {
        [id]: {
          session_id: id,
          status,
          agent_name: 'claude',
          tmux_socket: socket,
          tmux_session: 'push',
          tmux_pane: pane,
          ts: Date.now(),
          ...(status === 'running' ? { turn_started: Date.now() - 1000 } : {}),
        },
      },
      recent: [],
    }),
  )
}

/** what scripts/claude-hooks/message-stream.sh keeps of one MessageDisplay batch */
const batch = (index: number, delta: string) =>
  `${JSON.stringify({ session_id: id, hook_event_name: 'MessageDisplay', turn_id: 't', message_id: 'm', index, final: false, delta })}\n`

/** a Bash call in Claude's transcript format */
const toolLine = (n: number) =>
  `${JSON.stringify({ type: 'assistant', cwd: tree, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu${n}`, name: 'Bash', input: { command: `echo ${n}`, description: `第 ${n} 条探针命令` } }] } })}\n`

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

describe('Session change push', () => {
  beforeAll(async () => {
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    run(stack, ['start', '--home', home], stackEnv())
    mkdirSync(dirname(transcript), { recursive: true })
    writeFileSync(
      transcript,
      line('user', '先说点什么') + line('assistant', '好的，在做'),
    )
    // `cat` under the name claude: the pane runs an agent, input echoes
    const bin = join(state, 'bin')
    mkdirSync(bin)
    symlinkSync(run('which', ['cat']), join(bin, 'claude'))
    pane = run('tmux', [
      '-S',
      socket,
      'new-session',
      '-d',
      '-P',
      '-F',
      '#{pane_id}',
      '-s',
      'push',
      '-c',
      tree,
      join(bin, 'claude'),
    ])
    seed('idle')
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

  it('an appended line shows within a push, not a poll', async () => {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      locale: 'zh-CN',
    })
    try {
      const page = await context.newPage()
      await approve(page)
      await page.goto(`${base}/zh/console/sessions/${id}`)
      const thread = page.getByTestId('session-thread-scroll')
      await thread.getByText('好的，在做').waitFor({ timeout: 20_000 })
      const delays: Array<number> = []
      for (let i = 1; i <= 4; i++) {
        const probe = `推送探针 ${i}`
        // the page notes when the line first shows (its clock, same machine)
        const shown = page.evaluate(
          (text) =>
            new Promise<number>((resolve) => {
              const seen = () =>
                document
                  .querySelector('[data-testid=session-thread-scroll]')
                  ?.textContent.includes(text)
              const observer = new MutationObserver(() => {
                if (!seen()) return
                observer.disconnect()
                resolve(Date.now())
              })
              observer.observe(document.body, {
                childList: true,
                subtree: true,
                characterData: true,
              })
            }),
          probe,
        )
        // past the poll that just ran: let the page settle a random while
        await page.waitForTimeout(700 + Math.random() * 1500)
        const at = Date.now()
        appendFileSync(transcript, line('user', probe))
        delays.push((await shown) - at)
      }
      console.log('session-push delays (ms):', delays.join(' '))
      expect(Math.max(...delays)).toBeLessThan(900)
    } finally {
      await context.close()
    }
  }, 90_000)

  // Claude's reply streams in lines (MessageDisplay hook) long before its
  // transcript line: the page shows them as they come, then the line lands
  // in the same bubble — not a second copy, not typed out again.
  it('a streaming reply shows early and becomes its transcript line', async () => {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      locale: 'zh-CN',
    })
    const stream = join(
      home,
      '.local/state/wezdeck/claude-stream',
      `${id}.jsonl`,
    )
    try {
      seed('running')
      const page = await context.newPage()
      await approve(page)
      await page.goto(`${base}/zh/console/sessions/${id}`)
      const thread = page.getByTestId('session-thread-scroll')
      await thread.getByText('好的，在做').waitFor({ timeout: 20_000 })
      const agents = thread.locator('.message-agent')
      const before = await agents.count()
      await page.waitForTimeout(1000)
      mkdirSync(dirname(stream), { recursive: true })
      let at = Date.now()
      writeFileSync(stream, batch(0, '流式第一行\n'))
      // the bubble shows at once; its words then ink in at reading pace
      await expect
        .poll(() => agents.count(), { timeout: 5_000, interval: 20 })
        .toBe(before + 1)
      const first = Date.now() - at
      await thread.getByText('流式第一行').waitFor({ timeout: 5_000 })
      appendFileSync(stream, batch(1, '流式第二行\n'))
      await thread.getByText('流式第二行').waitFor({ timeout: 5_000 })
      expect(await agents.count()).toBe(before + 1)
      await agents
        .last()
        .evaluate((node) => node.setAttribute('data-probe', '1'))
      at = Date.now()
      appendFileSync(
        transcript,
        line('assistant', '流式第一行\n流式第二行\n第三行收尾'),
      )
      await thread.getByText('第三行收尾').waitFor({ timeout: 5_000 })
      console.log(`stream: bubble ${first} ms, landed ${Date.now() - at} ms`)
      expect(first).toBeLessThan(600)
      expect(await agents.count()).toBe(before + 1)
      await expect
        .poll(() => thread.locator('[data-probe] >> text=第三行收尾').count())
        .toBe(1)
    } finally {
      seed('idle')
      await context.close()
    }
  }, 90_000)

  // A running row's second line rolls up to the agent's newest step. Rows on
  // screen at the list's first render sit in AnimatePresence initial={false}
  // for good, and the reel mounted inside them used to start at its end: in
  // the real list it never rolled, only in the demo (2026-12-03).
  it('a running row rolls its step line in the real list', async () => {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      locale: 'zh-CN',
    })
    try {
      seed('running')
      const page = await context.newPage()
      await approve(page)
      await page.goto(`${base}/zh/console/sessions`)
      const preview = page.locator('[data-testid=chat-preview]').first()
      await preview.waitFor({ timeout: 20_000 })
      // the new line's offset in its row, every frame: 20 → 0 when it rolls
      await page.evaluate(() => {
        const w = window as unknown as { offsets: Array<number> }
        w.offsets = []
        const tick = () => {
          const box = document.querySelector('[data-testid=chat-preview]')
          const fresh = box?.querySelector('[data-line=in]')
          if (box && fresh) {
            const at = Math.round(
              fresh.getBoundingClientRect().y - box.getBoundingClientRect().y,
            )
            if (w.offsets.at(-1) !== at) w.offsets.push(at)
          }
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      appendFileSync(transcript, toolLine(1))
      await expect
        .poll(() => preview.textContent(), { timeout: 10_000 })
        .toContain('第 1 条探针命令')
      await page.waitForTimeout(600)
      const offsets = await page.evaluate(
        () => (window as unknown as { offsets: Array<number> }).offsets,
      )
      console.log('activity roll offsets:', offsets.join(' '))
      // in between: it slid, not jumped
      expect(offsets.some((at) => at > 2 && at < 18)).toBe(true)
    } finally {
      seed('idle')
      await context.close()
    }
  }, 90_000)
})
