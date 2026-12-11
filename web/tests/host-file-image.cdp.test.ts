// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/host-file-image.tsx web/src/features/host-file-sheet.tsx
// covers: web/src/lib/upload-image.ts native/wezdeck-host/session_file_image.go
// covers: native/wezdeck-host/session_file.go
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''

// a 3×2 PNG (zlib-stored rows), so the caption has a real pixel size
const PNG_3X2 =
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AAQQxwFgBB0gX7h/C5SAAAAABJRU5ErkJggg=='

function fixture() {
  const sessionId = `cdp-image-${Date.now().toString(36)}`
  const socketDir = mkdtempSync(join(tmpdir(), 'wd-image-tmux-'))
  const socket = join(socketDir, 'sock')
  const workDir = mkdtempSync(join(tmpdir(), 'wd-image-repo-'))
  const brainDir = join(
    homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
  )
  const logsDir = join(brainDir, '.system_generated', 'logs')
  const svgPath = join(workDir, 'icon.svg')
  const pngPath = join(workDir, 'shot.png')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args]).toString()
  mkdirSync(logsDir, { recursive: true })
  // the script and onload are probes: drawn with <img>, neither may run
  writeFileSync(
    svgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="window.__wdPwned=1"><script>window.__wdPwned=2</script><rect width="100" height="100" rx="23" fill="#11151c"/><rect x="14" y="37" width="72" height="26" rx="9" fill="#1f7fe6"/></svg>',
  )
  writeFileSync(pngPath, Buffer.from(PNG_3X2, 'base64'))
  writeFileSync(
    join(logsDir, 'transcript_full.jsonl'),
    `${[
      JSON.stringify({
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\nDraw the icon\n</USER_REQUEST>',
        created_at: '2026-12-11T09:00:00Z',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        content: `Icon: \`${svgPath}\`, screenshot: \`${pngPath}\``,
        created_at: '2026-12-11T09:00:05Z',
      }),
    ].join('\n')}\n`,
  )
  tmux('new-session', '-d', '-s', 'demo', '-c', workDir, 'cat')
  const pane = tmux('display-message', '-p', '-t', 'demo', '#{pane_id}').trim()
  tmux('set-option', '-p', '-t', pane, '@wezterm_pane_role', 'agent-cli:agy')
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {
        [sessionId]: {
          session_id: sessionId,
          tmux_socket: socket,
          tmux_session: 'demo',
          tmux_pane: pane,
          status: 'done',
          ts: Date.now(),
          last_user_prompt: 'Draw the icon',
          agent_name: 'agy',
        },
      },
      recent: [],
    }),
  )
  return {
    sessionId,
    svgPath,
    pngPath,
    cleanup() {
      try {
        tmux('kill-server')
      } catch {
        // already stopped
      }
      rmSync(brainDir, { recursive: true, force: true })
      rmSync(workDir, { recursive: true, force: true })
      rmSync(socketDir, { recursive: true, force: true })
    },
  }
}

describe.runIf(attention && devicesFile)(
  'Image files in the file viewer',
  () => {
    let browser: Browser | undefined
    let f: ReturnType<typeof fixture> | undefined
    beforeAll(async () => {
      f = fixture()
      browser = await chromium.launch()
    })
    afterAll(async () => {
      await browser?.close()
      f?.cleanup()
    })

    it('shows an SVG as a picture (source on demand, its scripts inert) and a PNG read in chunks', async () => {
      if (!browser || !f) throw new Error('fixture not ready')
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        locale: 'zh-CN',
      })
      const page = await context.newPage()
      await page.goto(
        `${base}/zh/console/sessions/${f.sessionId}?remote=1#pair=${encodeURIComponent(token)}${roomQuery}`,
      )
      const link = (path: string) =>
        page.locator(`[data-testid="host-file-link"][data-host-file="${path}"]`)
      await link(f.svgPath).waitFor({ timeout: 20_000 })
      await link(f.svgPath).click()

      const sheet = page.getByTestId('host-file-sheet')
      const image = sheet.getByTestId('host-file-image').locator('img')
      await image.waitFor({ timeout: 10_000 })
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0)
      // drawn large, not at an SVG's default 300×150 or its 100-unit box
      expect((await image.boundingBox())!.width).toBeGreaterThan(200)
      expect(await sheet.locator('code').count()).toBe(0)
      await sheet.getByRole('radio', { name: '源码' }).click()
      await expect.poll(() => sheet.innerText()).toContain('<svg')
      expect(
        await page.evaluate(
          () => (window as unknown as { __wdPwned?: number }).__wdPwned,
        ),
      ).toBeUndefined()
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden', timeout: 5_000 })

      await link(f.pngPath).click()
      const png = page
        .getByTestId('host-file-sheet')
        .getByTestId('host-file-image')
      await expect
        .poll(() =>
          png
            .locator('img')
            .evaluate((img: HTMLImageElement) =>
              img.complete ? `${img.naturalWidth}×${img.naturalHeight}` : '',
            )
            .catch(() => ''),
        )
        .toBe('3×2')
      await expect
        .poll(() => png.locator('figcaption').innerText())
        .toContain('3×2')
      await context.close()
    }, 60_000)
  },
)
