// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-sessions.tsx web/src/features/session-*
// covers: web/src/features/chat-* web/src/features/image-viewer.tsx web/src/features/use-image-zoom.ts web/src/lib/image-zoom.ts
// covers: web/src/features/device-state.ts web/src/features/console-me.tsx
// covers: native/wezdeck-host/remote_*.go native/wezdeck-host/session_*.go
// covers: native/wezdeck-host/agent_*.go native/wezdeck-host/claude_command.go
// covers: native/wezdeck-host/permission.go native/wezdeck-host/paste_safe.go
// covers: native/wezdeck-host/tool_patch.go native/wezdeck-host/turn_output.go
// covers: native/wezdeck-host/repo_alias.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Locator, Page } from '@playwright/test'
import { assertImageViewerGestures } from './image-viewer-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Phone writes end to end (docs/remote-access.md "Writes"): enable writing,
// approve the device on the host, open a session, send a message, and see it
// arrive in the session's tmux pane. NEVER point this at real sessions: the
// relay under test must run with
//   WEZDECK_ATTENTION_FILE=$WEZDECK_TEST_ATTENTION
//   WEZDECK_REMOTE_DEVICES=$WEZDECK_TEST_DEVICES
// so the only session it knows is the throwaway tmux pane made here.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
// the relay under test runs with WEZDECK_REMOTE_UPLOADS=$WEZDECK_TEST_UPLOADS
const uploadsDir = process.env.WEZDECK_TEST_UPLOADS ?? ''
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const repo = join(import.meta.dirname, '..', '..')
// A relay room keeps the throwaway host + browser off the real relay; start
// the test relay with WEZDECK_RELAY_URL=…/relay/host?room=$WEZDECK_REMOTE_ROOM.
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''

async function assertDraftInSecondLine(page: Page) {
  const row = page.locator('[data-session=demo-session]')
  await row.waitFor()
  const badge = row.getByTestId('chat-draft')
  await badge.waitFor()
  const titleBox = await row.getByTestId('chat-title').boundingBox()
  const badgeBox = await badge.boundingBox()
  expect(titleBox && badgeBox && badgeBox.y > titleBox.y).toBe(true)
  // the list paints the cached rows first (still 已完成) and the fresh read
  // lands after it: a busy machine made a single read see the cache
  // (the state is the avatar's dot and the preview's tone, not a word; a
  // row or a group's sub-row)
  await expect
    .poll(
      () =>
        row
          .locator('[data-testid=chat-preview], [data-testid=session-preview]')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-tone'))),
      { timeout: 10_000 },
    )
    .toEqual(['running'])
  expect(await row.innerText()).not.toContain('还没发的草稿')
}

async function assertSuggestionsClearImages(
  page: Page,
  box: Locator,
): Promise<Locator> {
  const thumbs = page.getByTestId('composer-images')
  await thumbs.getByRole('button', { name: '预览图片' }).waitFor()
  await box.fill('运行中')
  const suggestions = page.getByTestId('composer-sent-suggestions')
  await suggestions.waitFor({ timeout: 5_000 })
  const [suggestBox, thumbBox] = await Promise.all([
    suggestions.boundingBox(),
    thumbs.boundingBox(),
  ])
  expect(suggestBox && thumbBox).toBeTruthy()
  expect(suggestBox!.y + suggestBox!.height).toBeLessThanOrEqual(thumbBox!.y)
  return thumbs
}

describe.runIf(attention && devicesFile)('Phone writes into a session', () => {
  let browser: Browser
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-tmux-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args]).toString()
  /** the second pane (split -d), never the active one */
  const otherPane = () =>
    tmux('list-panes', '-t', 'demo', '-F', '#{pane_active} #{pane_id}')
      .split('\n')
      .find((line) => line.startsWith('0 '))
      ?.slice(2) ?? ''
  const setStatus = (status: string) => {
    const pane = tmux(
      'display-message',
      '-p',
      '-t',
      'demo',
      '#{pane_id}',
    ).trim()
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          'demo-session': {
            session_id: 'demo-session',
            tmux_socket: socket,
            tmux_session: 'demo',
            tmux_pane: pane,
            status,
            agent_name: 'demo-agent',
            last_user_prompt: '整理移动端交互',
            ts: Date.now(),
          },
          // a second session to move to: what was queued in one must not
          // show under another (the session page stays mounted)
          'other-session': {
            session_id: 'other-session',
            tmux_socket: socket,
            tmux_session: 'demo',
            tmux_pane: otherPane(),
            status: 'done',
            agent_name: 'other-agent',
            last_user_prompt: '另一个会话',
            ts: Date.now() - 1_000,
          },
        },
      }),
    )
  }

  beforeAll(async () => {
    // `cat` named claude: echoes like cat, and an archived session on it
    // still counts as an agent pane (the /new step below)
    const bin = mkdtempSync(join(tmpdir(), 'wd-bin-'))
    symlinkSync(
      execFileSync('which', ['cat']).toString().trim(),
      join(bin, 'claude'),
    )
    tmux(
      'new-session',
      '-d',
      '-s',
      'demo',
      '-x',
      '120',
      '-y',
      '20',
      join(bin, 'claude'),
    )
    // the other session gets a pane of its own (-d: the demo pane stays the
    // active one the steps below type into): one pane hosts one session, and
    // once demo's done is seen-acked it must stay listed (idle, from recent)
    tmux('split-window', '-d', '-t', 'demo', join(bin, 'claude'))
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    setStatus('done')
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    tmux('kill-server')
  })

  it('enable → approve → send arrives in the pane, also mid-turn', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(
      `${base}/zh/console/me/writing?remote=1${roomQuery}#pair=${token}`,
    )
    // data-remote-mode appears only after hydration: clicks land
    await page.locator('main[data-remote-mode]').waitFor({ timeout: 20_000 })
    await page.getByRole('button', { name: '申请授权' }).click()
    const command = page.locator('code', { hasText: '--approve' })
    await command.waitFor({ timeout: 20_000 })
    const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
    expect(id).toMatch(/^[0-9a-f]{16}$/)
    execFileSync(
      join(repo, 'scripts/dev/install-remote-relay.sh'),
      ['--approve', id ?? ''],
      {
        env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile },
      },
    )
    await page.getByRole('button', { name: '重新检查' }).click()
    await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })

    await page.goto(`${base}/zh/console/sessions`)
    await page.locator('[data-session=demo-session]').click()
    await page.waitForURL('**/console/sessions/demo-session')
    const box = page.getByLabel('发给智能体的消息')
    // an unsent draft survives leaving the page
    await box.fill('还没发的草稿')
    setStatus('running')
    await page.goto(`${base}/zh/console/sessions`)
    await assertDraftInSecondLine(page)
    await page.locator('[data-session=demo-session]').click()
    // a phone's push waits two frames for the last-opened mark (session-recent.ts)
    await page.waitForURL('**/console/sessions/demo-session')
    setStatus('done')
    await page.reload()
    await expect
      .poll(() => page.getByLabel('发给智能体的消息').inputValue(), {
        timeout: 15_000,
      })
      .toBe('还没发的草稿')
    await box.fill('来自手机的消息')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    // the composer empties as the message goes out, not after a refetch
    await expect.poll(() => box.inputValue(), { timeout: 1_000 }).toBe('')
    // optimistic: the dashed bubble is in the thread at once, then turns
    // queued once the host took it (normal bubble when the transcript has it)
    const bubble = page.locator(
      '[data-pending="sending"], [data-pending="queued"]',
      {
        hasText: '来自手机的消息',
      },
    )
    await bubble.waitFor({ timeout: 1_000 })
    await expect
      .poll(() => bubble.getAttribute('data-pending'), { timeout: 15_000 })
      .toBe('queued')
    const deadline = Date.now() + 5_000
    while (
      !tmux('capture-pane', '-p', '-t', 'demo').includes('来自手机的消息')
    ) {
      if (Date.now() > deadline)
        throw new Error('message never reached the pane')
      await page.waitForTimeout(200)
    }

    // queued bubbles belong to their session: switch away via list and back
    await page.getByRole('button', { name: '会话', exact: true }).click()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    await page.locator('[data-session=other-session]').click()
    await page.waitForURL('**/console/sessions/other-session')
    await page.waitForTimeout(500)
    expect(await page.locator('[data-pending]').count()).toBe(0)
    await page.getByRole('button', { name: '会话', exact: true }).click()
    await page.waitForURL(/\/console\/sessions(\?[^/]*)?$/)
    await page.locator('[data-session=demo-session]').click()
    await page.waitForURL('**/console/sessions/demo-session')
    await bubble.waitFor({ timeout: 5_000 })

    // the sticky composer rests flush with the scroller bottom, so starting
    // a drag never makes it jump down by the page padding
    const gap = await page.evaluate(() => {
      const form = document.querySelector('#session-composer')?.closest('form')
      const scroller = form?.closest('.overflow-y-auto')
      if (!form || !scroller) return -1
      return Math.round(
        scroller.getBoundingClientRect().bottom -
          form.getBoundingClientRect().bottom,
      )
    })
    expect(gap).toBe(0)

    // every hosted agent takes input mid-turn (queued / steered by its TUI)
    setStatus('running')
    await page.waitForTimeout(3_000) // let the page poll the new status
    await box.fill('运行中也能发')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const busyDeadline = Date.now() + 8_000
    while (!tmux('capture-pane', '-p', '-t', 'demo').includes('运行中也能发')) {
      if (Date.now() > busyDeadline)
        throw new Error('mid-turn message never reached the pane')
      await page.waitForTimeout(200)
    }

    // back from the background: the page refetches at once, silently — no
    // "up to date" line; only repeated failed polls show the stale note
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.waitForTimeout(1_000)
    expect(await page.getByTestId('session-sync').count()).toBe(0)
    expect(await page.getByTestId('session-stale').count()).toBe(0)
    // a screenshot rides along as an attachment (diagnostics are pulled by
    // the host now: wezdeck-host diag, not a composer toggle)
    if (uploadsDir) {
      expect(await page.getByRole('button', { name: '诊断' }).count()).toBe(0)
      await page.getByTestId('composer-tools-button').click()
      await page
        .locator('[data-testid=composer-tools] input[accept="image/*"]')
        .setInputFiles({
          name: 'shot.png',
          mimeType: 'image/png',
          buffer: onePixelPng,
        })
      // the pick sits in its own row above the input, not inside the menu
      const thumbs = await assertSuggestionsClearImages(page, box)
      expect(
        await page.getByTestId('composer-tools').locator('img').count(),
      ).toBe(0)
      // back (the phone's gesture) closes the preview and stays on the page
      const here = page.url()
      await thumbs.getByRole('button', { name: '预览图片' }).click()
      await page.getByTestId('image-viewer').waitFor()
      await page.goBack()
      await expect.poll(() => page.getByTestId('image-viewer').count()).toBe(0)
      expect(page.url()).toBe(here)
      await assertImageViewerGestures(page, box, thumbs)
      await box.fill('键盘弹出时消息没跟上')
      await page.getByRole('button', { name: '发送', exact: true }).click()
      const fileDeadline = Date.now() + 20_000
      let screen = ''
      while (
        !(screen = tmux(
          'capture-pane',
          '-p',
          '-J',
          '-S',
          '-60',
          '-t',
          'demo',
        )).includes('图片1: ')
      ) {
        if (Date.now() > fileDeadline)
          throw new Error(`attachments never reached the pane:\n${screen}`)
        await page.waitForTimeout(250)
      }
      expect(screen).toContain('[网页附件]')
      await sendsDataFile(page, box, tmux)
    }

    await commandsAndResume(page, tmux)
    await followsNewSession(page, tmux, socket, setStatus)
    await followsCodexPaneAvailability(page, tmux, socket)
    await context.close()
  }, 120_000)
})

/**
 * /new in the pane: a command is not queued as a message, and once the hook
 * has archived the old session marked cleared_to the new one (what emit.sh
 * pane-evict leaves; no entry for the new id yet), the page follows it.
 */
async function followsNewSession(
  page: Page,
  tmux: (...args: Array<string>) => string,
  socket: string,
  setStatus: (status: string) => void,
) {
  setStatus('done')
  await page.waitForTimeout(2_500)
  const queued = () =>
    page
      .getByLabel('排队中的消息')
      .textContent({ timeout: 1_000 })
      .catch(() => '')
  const before = await queued()
  await page.getByLabel('发给智能体的消息').fill('/new')
  // optimistic new chat (docs/web-motion.md): from the frame after the click
  // until the host names the next chat, no read-only notice and no lost
  // composer. The demo pane has no transcript (the stack's relay reads the
  // real HOME), so the emptied thread is covered by
  // session-new-chat-overlay.unit.test.ts, not here.
  await page.evaluate(() => {
    const seen = {
      readOnly: 0,
      noComposer: 0,
      frames: 0,
    }
    let live = true
    // each frame from the click on (the capture listener runs before React's)
    const sample = () => {
      if (!live) return
      seen.frames++
      if (document.body.innerText.includes('此会话仅供查看')) seen.readOnly++
      if (!document.querySelector('[data-text-field="true"]')) seen.noComposer++
      requestAnimationFrame(sample)
    }
    document.addEventListener('click', () => requestAnimationFrame(sample), {
      capture: true,
      once: true,
    })
    ;(window as unknown as { __newChat: unknown }).__newChat = {
      seen,
      stop: () => (live = false),
    }
  })
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('新对话已开始').waitFor({ timeout: 10_000 })
  expect(await page.getByText('已发送命令 /new').count()).toBe(0)
  expect(await queued()).toBe(before)
  const pane = tmux('display-message', '-p', '-t', 'demo', '#{pane_id}').trim()
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {},
      recent: [
        {
          session_id: 'demo-session',
          tmux_socket: socket,
          tmux_session: 'demo',
          tmux_pane: pane,
          last_status: 'done',
          archived_ts: Date.now(),
          cleared_to: 'demo-next',
        },
      ],
    }),
  )
  // /new starts the next chat of the same session (docs/session-identity.md):
  // the URL and the session stay, the page shows the new chat.
  await expect
    .poll(
      () => page.getByTestId('session-title').getAttribute('data-chat-id'),
      { timeout: 20_000 },
    )
    .toBe('demo-next')
  const newChat = await page.evaluate(() => {
    const probe = (
      window as unknown as {
        __newChat: { seen: Record<string, number>; stop: () => void }
      }
    ).__newChat
    probe.stop()
    return probe.seen
  })
  expect(newChat.frames).toBeGreaterThan(0)
  expect(newChat).toMatchObject({ readOnly: 0, noComposer: 0 })
  expect(new URL(page.url()).pathname).toMatch(
    /\/console\/sessions\/demo-session$/,
  )
  expect(
    await page.getByTestId('session-title').getAttribute('data-session-id'),
  ).toBe('demo-session')
  expect(await page.getByText('这个窗格已切换会话，已跟过去').count()).toBe(0)
}

/**
 * Claude sessions: 命令 sends a slash command into the pane; a bare /resume
 * typed in the composer opens 恢复会话 instead of being sent (the TUI picker
 * is not usable from a phone). The demo pane runs `cat` named claude, so the
 * host reports the agent from the pane's command (no transcript yet).
 */
/**
 * A data export goes up as picked, typed by its name (the MIME a phone gives
 * a csv is often application/vnd.ms-excel), and reaches the agent as 文件N
 * with its original name.
 */
async function sendsDataFile(
  page: Page,
  box: Locator,
  tmux: (...args: Array<string>) => string,
) {
  // the screenshot sent just before is stored shrunk to a JPEG
  const files = readdirSync(uploadsDir)
  expect(files.some((name) => /^img-.*\.jpg$/.test(name))).toBe(true)
  await page.getByTestId('composer-tools-button').click()
  await page.getByTestId('composer-pick-file').setInputFiles({
    name: '步数 导出.csv',
    mimeType: 'application/vnd.ms-excel',
    buffer: Buffer.from('date,steps\n2026-12-01,1000\n'),
  })
  await page.getByTestId('composer-file').waitFor()
  await box.fill('导入这份数据')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const dataDeadline = Date.now() + 20_000
  let screen = ''
  while (
    !(screen = tmux(
      'capture-pane',
      '-p',
      '-J',
      '-S',
      '-60',
      '-t',
      'demo',
    )).includes('文件1: ')
  ) {
    if (Date.now() > dataDeadline)
      throw new Error(`data file never reached the pane:\n${screen}`)
    await page.waitForTimeout(250)
  }
  expect(screen).toContain('原名 步数_导出.csv')
  const stored = readdirSync(uploadsDir).find((name) =>
    /^file-.*-步数_导出\.csv$/.test(name),
  )
  expect(stored).toBeTruthy()
}

async function commandsAndResume(
  page: Page,
  tmux: (...args: Array<string>) => string,
) {
  const entry = await sheetsCloseOnBack(page)
  await page.getByTestId('composer-tools-button').click()
  await page
    .getByTestId('composer-tools')
    .getByRole('button', { name: '命令' })
    .click()
  await page
    .getByTestId('session-commands')
    .getByRole('button', { name: /\/context/ })
    .click()
  const deadline = Date.now() + 8_000
  while (!tmux('capture-pane', '-p', '-t', 'demo').includes('/context')) {
    if (Date.now() > deadline)
      throw new Error('/context never reached the pane')
    await page.waitForTimeout(200)
  }
  await page.getByLabel('发给智能体的消息').fill('/resume')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByTestId('resume-sheet').waitFor({ timeout: 10_000 })
  expect(tmux('capture-pane', '-p', '-t', 'demo')).not.toMatch(/^\/resume$/m)
  await page.keyboard.press('Escape')
  await page
    .getByTestId('resume-sheet')
    .waitFor({ state: 'detached', timeout: 5_000 })
  // closed by Esc / a pick: the entries the sheets pushed are gone too
  await expect.poll(() => historyIndex(page)).toBe(entry)
}

const historyIndex = (page: Page) =>
  page.evaluate(
    () =>
      (window.history.state as { __TSR_index?: number } | null)?.__TSR_index ??
      0,
  )

/**
 * The system back closes the top sheet on the same URL (docs/web-pwa.md
 * "Back"): a step sheet steps back first; a sheet that opened another in
 * its place (消息操作 → 命令) closes alone, the first one stays closed.
 */
async function sheetsCloseOnBack(page: Page) {
  const here = page.url()
  const start = await historyIndex(page)
  const tools = page.getByTestId('composer-tools')
  await page.getByTestId('composer-tools-button').click()
  await page.getByTestId('send-timing-button').click()
  await tools.getByRole('group', { name: '发送时机' }).waitFor()
  await page.goBack()
  await page.getByTestId('send-timing-button').waitFor()
  await page.goBack()
  await expect.poll(() => tools.count()).toBe(0)
  expect(page.url()).toBe(here)
  await expect.poll(() => historyIndex(page)).toBe(start)

  await page.getByTestId('composer-tools-button').click()
  await tools.getByRole('button', { name: '命令' }).click()
  await page.getByTestId('session-commands').waitFor()
  await page.goBack()
  await expect.poll(() => page.getByTestId('session-commands').count()).toBe(0)
  await expect.poll(() => tools.count()).toBe(0)
  expect(page.url()).toBe(here)
  await expect.poll(() => historyIndex(page)).toBe(start)
  return start
}

async function followsCodexPaneAvailability(
  page: Page,
  tmux: (...args: Array<string>) => string,
  socket: string,
) {
  const box = page.getByLabel('发给智能体的消息')
  const bin = mkdtempSync(join(tmpdir(), 'wd-codex-'))
  const codex = join(bin, 'codex')
  symlinkSync('/bin/cat', codex)
  const pane = tmux('new-window', '-d', '-P', '-F', '#{pane_id}', codex).trim()
  const session = 'codex-read-only'
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {
        [session]: {
          session_id: session,
          tmux_socket: socket,
          tmux_pane: pane,
          tmux_session: 'demo',
          agent_name: 'codex',
          status: 'running',
          ts: Date.now(),
        },
      },
    }),
  )
  await page.goto(`${base}/zh/console/sessions/${session}`)
  await box.waitFor()
  tmux('respawn-pane', '-k', '-t', pane, '/bin/cat')
  await page.getByText('此会话仅供查看。').waitFor({ timeout: 10_000 })
  expect(await box.count()).toBe(0)
  tmux('respawn-pane', '-k', '-t', pane, codex)
  await box.waitFor({ timeout: 10_000 })
  expect(await page.getByText('此会话仅供查看。').count()).toBe(0)
}
