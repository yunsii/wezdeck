// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/features/composer-expansion.tsx web/src/features/message-composer.tsx web/src/features/message-composer-keys.ts
// covers: web/src/features/session-composer.tsx web/src/features/composer-enter.ts
// covers: web/src/features/chat-scroll.ts
// covers: web/src/features/console-sessions.tsx web/src/features/console-keys.tsx
// covers: web/src/lib/use-draft.ts web/src/features/composer-images.ts
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import {
  assertTouchPhoneEnter,
  expandedComposer,
} from './composer-expansion-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { expectComposerHeightMotion } from './composer-motion-helper'
import { confirmNewConversationToastFlow } from './session-new-toast-capture'
import { hydrated } from './hydrated'
import { approveDevice } from './approve-device'

// The composer and thread on a desktop browser: a new session with no
// messages yet (only the pane's screen) lands at the bottom; Enter sends,
// Shift+Enter breaks the line, an IME's Enter does neither; a pasted
// screenshot joins the picked images. On a touch phone Enter is a new line.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''

const fromBottom = (page: Page) =>
  page.evaluate(() => {
    const scroller =
      document.querySelector<HTMLElement>(
        '[data-testid=session-thread-scroll].overflow-y-auto',
      ) ??
      document.querySelector('#session-composer')?.closest('.overflow-y-auto')
    if (!scroller) return -1
    return Math.round(
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
    )
  })

const threadOverflows = (page: Page) =>
  page.evaluate(() => {
    const s =
      document.querySelector<HTMLElement>(
        '[data-testid=session-thread-scroll].overflow-y-auto',
      ) ??
      document.querySelector('#session-composer')?.closest('.overflow-y-auto')
    return s ? s.scrollHeight > s.clientHeight + 100 : false
  })

const approve = approveDevice

// each case pairs a device first: ~7 s alone, past 15 s in a loaded gate
describe.runIf(attention && devicesFile)('Composer on a desktop', () => {
  let browser: Browser
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-tmux-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args]).toString()
  /** (re)register the fresh session: idle, not done — a done one is acked
   * into recent once shown, and a recent row on a `cat` pane is not listed */
  let seed = (_status = 'idle') => {}

  beforeAll(async () => {
    // a tall screen and no transcript: the page shows the screen only
    tmux('new-session', '-d', '-s', 'fresh', '-x', '120', '-y', '80', 'cat')
    for (let i = 1; i <= 70; i++)
      tmux('send-keys', '-t', 'fresh', '-l', `line ${i}\n`)
    const pane = tmux('list-panes', '-t', 'fresh', '-F', '#{pane_id}').trim()
    seed = (status = 'idle') =>
      writeFileSync(
        attention,
        JSON.stringify({
          entries: {
            'fresh-session': {
              session_id: 'fresh-session',
              tmux_socket: socket,
              tmux_session: 'fresh',
              tmux_pane: pane,
              status,
              // a branch: the status bar under the composer shows
              git_branch: 'master',
              agent_name: 'fresh-agent',
              ts: Date.now(),
            },
          },
        }),
      )
    seed()
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    try {
      tmux('kill-server')
    } catch {
      // already gone: a failed case must not also fail the cleanup
    }
  })

  it('lands at the bottom, Enter sends, Shift+Enter breaks, paste adds an image', async () => {
    seed()
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await approve(page)
    await page.goto(`${base}/zh/console/sessions/fresh-session`)
    await hydrated(page)
    await page.getByText('line 70').waitFor({ timeout: 15_000 })
    // the screen is taller than the window: the page must sit at its end
    await expect
      .poll(() => threadOverflows(page), { timeout: 5_000 })
      .toBe(true)
    await expect
      .poll(() => fromBottom(page), { timeout: 5_000 })
      .toBeLessThan(4)

    const box = page.getByLabel('发给 Agent 的消息')
    // Space anywhere on the page puts the caret in the composer, no space typed
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.keyboard.press('Space')
    expect(await box.evaluate((el) => el === document.activeElement)).toBe(true)
    expect(await box.inputValue()).toBe('')
    // on a button Space still presses it (opens 会话操作), focus stays there
    const keys = page.getByTestId('session-actions-button')
    await keys.focus()
    await page.keyboard.press('Space')
    await page.getByTestId('session-actions-sheet').waitFor({ timeout: 2_000 })
    expect(await box.evaluate((el) => el === document.activeElement)).toBe(
      false,
    )
    await page.keyboard.press('Escape')
    // a focused session row is a link, not a control Space presses: Space
    // reaches the composer instead of page-scrolling the list
    await page
      .getByTestId('session-actions-sheet')
      .waitFor({ state: 'detached', timeout: 2_000 })
    const row = page.locator('[data-session="fresh-session"]').first()
    await row.focus()
    await page.keyboard.press('Space')
    expect(await box.evaluate((el) => el === document.activeElement)).toBe(true)
    await box.click()
    await box.pressSequentially('第一行')
    await page.keyboard.press('Shift+Enter')
    await box.pressSequentially('第二行')
    expect(await box.inputValue()).toBe('第一行\n第二行')
    // an IME's Enter confirms a candidate, it does not send
    await box.evaluate((el) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    expect(await box.inputValue()).toBe('第一行\n第二行')

    // a screenshot pasted into the box joins the images
    await box.evaluate((el) => {
      const png = Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        ),
        (c) => c.charCodeAt(0),
      )
      const data = new DataTransfer()
      data.items.add(new File([png], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await expect
      .poll(() => page.locator('[data-testid=composer-images] img').count())
      .toBe(1)
    // the image leaves [图片1] at the caret; removing it takes the token too
    await expect.poll(() => box.inputValue()).toBe('第一行\n第二行 [图片1] ')
    await pickSurvivesReload(page)
    // the thumbnail is labelled 图片1; its label puts the token in again
    const label = page
      .getByTestId('composer-images')
      .getByRole('button', { name: '图片1', exact: true })
    await label.click()
    await expect
      .poll(() => box.inputValue())
      .toBe('第一行\n第二行 [图片1] [图片1] ')
    await caretAtEnd(box)
    await box.fill('第一行\n第二行 [图片1] ')
    // Backspace takes the space, then the whole token in one press
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    expect(await box.inputValue()).toBe('第一行\n第二行 ')
    await box.fill('第一行\n第二行 [图片1] ')
    await page.getByRole('button', { name: '移除图片' }).click()
    await expect.poll(() => box.inputValue()).toBe('第一行\n第二行')

    await box.press('Enter')
    await expect.poll(() => box.inputValue(), { timeout: 2_000 }).toBe('')
    // working shows at once (optimistic), not after the host's next poll
    await page.locator('[data-activity=working]').waitFor({ timeout: 1_500 })
    const deadline = Date.now() + 8_000
    while (!tmux('capture-pane', '-p', '-t', 'fresh').includes('第二行')) {
      if (Date.now() > deadline)
        throw new Error('message never reached the pane')
      await page.waitForTimeout(200)
    }

    seed('idle')
    await page.locator('[data-activity=working]').waitFor({ state: 'hidden' })
    await shortcutsSheet(page)

    // Alt+N from inside the composer runs /new in this pane.
    await confirmNewConversationToastFlow(page, 'shortcut')
    await expect
      .poll(() => tmux('capture-pane', '-p', '-t', 'fresh'))
      .toContain('/new')
    expect(page.url()).toContain('/console/sessions/fresh-session')

    // Alt+/ opens global search from the detail page on wide screens.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.keyboard.press('Alt+Slash')
    const focused = () =>
      page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    await expect.poll(focused).toBe('global-session-search-input')
    await page.keyboard.press('Escape')

    await caretFollowsPreference(page)
    await context.close()
  }, 45_000)

  it('animates composer height and keeps its buttons level at the bottom', async () => {
    seed('running')
    const page = await browser.newPage({
      viewport: { width: 1280, height: 720 },
      locale: 'zh-CN',
    })
    try {
      await approve(page)
      await page.goto(`${base}/zh/console/sessions/fresh-session`)
      await hydrated(page)
      await expectComposerHeightMotion(page)
    } finally {
      await page.close()
    }
  }, 45_000)

  it('clear: × with undo, Esc blurs; a send left mid-upload keeps no draft', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    await holdUploads(context)
    seed('running') // not acked away while the page shows it
    const page = await context.newPage()
    await approve(page)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    })
    await clearThenLeaveMidUpload(page, () => seed('idle'))
    await context.close()
  }, 45_000)

  it('on a touch phone Enter adds a line and the composer expands to full width', async () => {
    const context = await browser.newContext({
      ...devices['iPhone 13'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await approve(page)
    await assertTouchPhoneEnter(
      page,
      `${base}/zh/console/sessions/fresh-session`,
    )
    await expandedComposer(page, `${base}/zh/console/sessions/fresh-session`)
    await context.close()
  }, 45_000)

  it('on a touch tablet with a hardware keyboard Enter sends and Shift+Enter breaks', async () => {
    const context = await browser.newContext({
      viewport: { width: 1024, height: 768 },
      hasTouch: true,
      isMobile: true,
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await approve(page)
    await assertTabletHardwareEnter(page)
    await context.close()
  }, 45_000)
})

async function assertTabletHardwareEnter(page: Page) {
  await page.goto(`${base}/zh/console/sessions/fresh-session`)
  await hydrated(page)
  const box = page.getByLabel('发给 Agent 的消息')
  await box.waitFor({ timeout: 15_000 })
  await box.click()
  await box.fill('平板第一行')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('平板第二行')
  expect(await box.inputValue()).toBe('平板第一行\n平板第二行')
  await page.keyboard.press('Enter')
  await expect.poll(() => box.inputValue(), { timeout: 2_000 }).toBe('')
}

/**
 * The caret: the browser's bar by default, a block once picked in 我的 › 外观,
 * kept across a reload.
 */
async function caretFollowsPreference(page: Page) {
  const box = page.getByLabel('发给 Agent 的消息')
  const caret = () =>
    box.evaluate((el) => getComputedStyle(el).getPropertyValue('caret-shape'))
  expect(await caret()).toBe('bar')
  await page.goto(`${base}/zh/console/me/appearance`)
  await hydrated(page)
  await page
    .getByRole('radiogroup', { name: '输入光标' })
    .getByRole('radio', { name: '方块' })
    .click()
  await page.goto(`${base}/zh/console/sessions/fresh-session`)
  await hydrated(page)
  await box.waitFor({ timeout: 15_000 })
  expect(await caret()).toBe('block')
}

/**
 * The caret lands after an inserted token on the next frame: wait for it,
 * or a following fill's select-all is undone by it and the text doubles.
 */
async function caretAtEnd(box: Locator) {
  await expect
    .poll(() =>
      box.evaluate(
        (el: HTMLTextAreaElement) =>
          el === document.activeElement &&
          el.selectionStart === el.value.length,
      ),
    )
    .toBe(true)
}

/** a reload keeps the picture with the draft, not only its [图片1] */
async function pickSurvivesReload(page: Page) {
  const box = page.getByLabel('发给 Agent 的消息')
  expect(
    await page.evaluate(() =>
      localStorage.getItem('wezdeck.draft.fresh-session'),
    ),
  ).toBe('第一行\n第二行 [图片1] ')
  await page.reload()
  await box.waitFor({ timeout: 15_000 })
  await expect
    .poll(() => page.locator('[data-testid=composer-images] img').count(), {
      timeout: 5_000,
    })
    .toBe(1)
  expect(
    await page.evaluate(() =>
      localStorage.getItem('wezdeck.draft.fresh-session'),
    ),
  ).toBe('第一行\n第二行 [图片1] ')
  await expect.poll(() => box.inputValue()).toBe('第一行\n第二行 [图片1] ')
  await box.click()
}

/**
 * `?` and the sidebar entry open the shortcut list; Esc closes it, a second
 * Esc lets go of the entry, and Space then reaches the composer.
 */
async function shortcutsSheet(page: Page) {
  const box = page.getByLabel('发给 Agent 的消息')
  // shortcuts: `?` and the sidebar entry open the list
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press('Shift+Slash')
  const keysSheet = page.getByTestId('keys-sheet')
  await keysSheet.waitFor({ timeout: 2_000 })
  expect(await keysSheet.innerText()).toContain('Alt+J')
  // `o` (在终端中打开) needs the local Runtime: not listed over the remote link
  expect(await keysSheet.innerText()).not.toContain('在终端中打开')
  await page.keyboard.press('Escape')
  await keysSheet.waitFor({ state: 'hidden', timeout: 2_000 })
  await page.getByTestId('keys-entry').click()
  await keysSheet.waitFor({ timeout: 2_000 })
  await page.keyboard.press('Escape')
  await keysSheet.waitFor({ state: 'hidden', timeout: 2_000 })
  // focus came back to the entry; Esc lets go of it, then Space reaches
  // the composer instead of pressing the entry again
  await page.keyboard.press('Escape')
  expect(
    await page.evaluate(() => document.activeElement === document.body),
  ).toBe(true)
  await page.keyboard.press('Space')
  expect(await box.evaluate((el) => el === document.activeElement)).toBe(true)
  expect(await keysSheet.isVisible()).toBe(false)
}

/**
 * × clears with an undo, Esc blurs; a send with an image left at once
 * (upload still running) keeps no draft — the composer cleared through a
 * state updater that never ran once the page was gone.
 */
async function clearThenLeaveMidUpload(page: Page, settle: () => void) {
  await page.goto(`${base}/zh/console/sessions/fresh-session`)
  await hydrated(page)
  const box = page.getByLabel('发给 Agent 的消息')
  await box.waitFor({ timeout: 15_000 })
  const clear = page.getByTestId('composer-clear')
  expect(await clear.count()).toBe(0)
  // The input keeps its one-line format and the status sits directly below.
  const layout = () =>
    page.evaluate(() => {
      const field = document
        .querySelector('#session-composer')
        ?.closest('[data-text-field="true"]')
      const pill = document.querySelector(
        '[data-testid=session-statusbar] .session-tag',
      )
      if (!field || !pill) return null
      const f = field.getBoundingClientRect()
      return {
        height: f.height,
        gap: pill.getBoundingClientRect().top - f.bottom,
      }
    })
  await expect
    .poll(async () => (await layout())?.height, { timeout: 10_000 })
    .toBe(48)
  await expect
    .poll(async () => (await layout())?.gap, { timeout: 10_000 })
    .toBeGreaterThan(0)
  // a tap on the field's own padding, off the textarea, focuses it
  // (field-box.ts)
  const field = page.locator('[data-text-field]:has(#session-composer)')
  const fieldBox = (await field.boundingBox())!
  await field.tap({ position: { x: fieldBox.width / 2, y: 2 } })
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.id))
    .toBe('session-composer')
  // Reduced transparency makes the sticky header opaque.
  const headerAlpha = await page
    .getByTestId('session-header')
    .evaluate((el) => {
      const c = getComputedStyle(el).backgroundColor
      // oklab(… / 0.95) or rgba(…, 0.95): an alpha below 1 shows through
      const alpha =
        /\/\s*([\d.]+)\)/.exec(c) ?? /rgba\([^)]*,\s*([\d.]+)\)/.exec(c)
      return alpha ? Number(alpha[1]) : 1
    })
  expect(headerAlpha).toBe(1)
  await box.fill('要清掉的草稿')
  await page.getByTestId('composer-tools-button').click()
  await clear.click()
  expect(await box.inputValue()).toBe('')
  expect(
    await page.evaluate(() =>
      localStorage.getItem('wezdeck.draft.fresh-session'),
    ),
  ).toBeNull()
  // the toast drops in under the session's top bar, not over its back
  // button (polled: it slides in from above)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const toast = document.querySelector('[data-sonner-toast]')
        const head = document.querySelector('[data-testid=session-header]')
        return toast && head
          ? toast.getBoundingClientRect().top >=
              head.getBoundingClientRect().bottom - 1
          : null
      }),
    )
    .toBe(true)
  await page.getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => box.inputValue()).toBe('要清掉的草稿')
  // Once idle, Esc blurs the composer (IM); draft stays until × clears it.
  settle()
  // the composer's own reading, not the turn line's: a working line not
  // drawn yet also counts as hidden, and Esc then interrupted instead
  // (the idle status crosses host and a 1 s detail poll: past the 1 s
  // default under a loaded gate)
  await expect
    .poll(() => box.getAttribute('data-esc'), { timeout: 10_000 })
    .toBe('blur')
  await box.press('Escape')
  expect(await box.evaluate((el) => el !== document.activeElement)).toBe(true)
  expect(await box.inputValue()).toBe('要清掉的草稿')

  // the clear toasts sit under the header: move the pointer off them (a
  // hovered toast holds its timer) and let them go before the send
  await page.mouse.move(5, 830)
  await page.locator('[data-sonner-toast]').first().waitFor({
    state: 'detached',
    timeout: 10_000,
  })
  // send with an image and leave at once (the upload still running):
  // coming back finds an empty composer, not the sent message
  await box.fill('带图的消息 ')
  await box.evaluate((el) => {
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      ),
      (c) => c.charCodeAt(0),
    )
    const data = new DataTransfer()
    data.items.add(new File([png], 'shot.png', { type: 'image/png' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  await expect
    .poll(() => page.locator('[data-testid=composer-images] img').count())
    .toBe(1)
  const back = page.getByRole('button', { name: '会话', exact: true })
  await page.evaluate(() => {
    const send = document.querySelector<HTMLButtonElement>(
      'button[type=submit][aria-label="发送"]',
    )
    send?.click()
  })
  await back.click()
  // and straight back in while the upload is still held (in-app, no reload)
  await page.locator('[data-session=fresh-session]').click()
  await page.waitForURL('**/console/sessions/fresh-session')
  await box.waitFor({ timeout: 15_000 })
  await page.waitForTimeout(500) // saved picks load from IndexedDB
  const empty = async (when: string) => {
    expect(await box.inputValue(), when).toBe('')
    expect(
      await page.locator('[data-testid=composer-images] img').count(),
      when,
    ).toBe(0)
    expect(
      await page.evaluate(() =>
        localStorage.getItem('wezdeck.draft.fresh-session'),
      ),
      when,
    ).toBeNull()
  }
  await empty('back in mid-upload')
  const queuedImage = page
    .locator('[data-pending]')
    .locator('button[aria-label=图片1]')
  await queuedImage.locator('img').waitFor({ timeout: 12_000 })
  await queuedImage.click()
  const preview = page.getByTestId('image-viewer').locator('img')
  await expect.poll(() => preview.getAttribute('src')).toMatch(/^blob:/)
  const viewer = page.getByTestId('image-viewer')
  await viewer.getByRole('button', { name: '原尺寸' }).click()
  await viewer.getByRole('button', { name: '适应屏幕' }).waitFor()
  await preview.click()
  await preview.waitFor({ state: 'detached' })
  await page.reload()
  await box.waitFor({ timeout: 15_000 })
  await empty('after a reload')
  const stored = await page.evaluate(async () => {
    const cache = await caches.open('wezd-upload-originals-v1')
    const key = (await cache.keys()).at(0)
    return key && (await cache.match(key))?.headers.get('content-type')
  })
  expect(stored).toBe('image/jpeg')
}

/** Hold uploads for navigation and drop image reads to verify local previews. */
async function holdUploads(context: BrowserContext) {
  await context.addInitScript(() => {
    type Send = (this: unknown, data: unknown) => void
    for (const proto of [WebSocket.prototype, RTCDataChannel.prototype]) {
      const target = proto as unknown as { send: Send }
      const send = target.send
      target.send = function (data) {
        if (typeof data === 'string' && data.includes('"upload.get"')) return
        if (typeof data === 'string' && data.includes('"upload"'))
          setTimeout(() => send.call(this, data), 1_500)
        else send.call(this, data)
      }
    }
  })
}
