// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/styles/motion.css web/src/features/session-split.tsx
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''

describe.runIf(attention)('Phone session entry motion', () => {
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-entry-')), 'sock')
  let browser: Awaited<ReturnType<typeof chromium.launch>>

  beforeAll(async () => {
    const cwd = join(dirname(socket), 'session')
    mkdirSync(cwd)
    const tmux = (...args: Array<string>) =>
      execFileSync('tmux', ['-S', socket, ...args])
        .toString()
        .trim()
    tmux('new-session', '-d', '-s', 'entry', '-c', cwd, 'cat')
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          'entry-session': {
            session_id: 'entry-session',
            tmux_socket: socket,
            tmux_session: 'entry',
            tmux_pane: tmux(
              'display-message',
              '-p',
              '-t',
              'entry',
              '#{pane_id}',
            ),
            status: 'running',
            agent_name: 'claude',
            ts: Date.now(),
          },
        },
      }),
    )
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    execFileSync('tmux', ['-S', socket, 'kill-server'])
  })

  it('keeps the outgoing list snapshot at its captured size', async () => {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
    await page
      .locator('[data-session=entry-session]')
      .waitFor({ timeout: 20_000 })
    await page.evaluate(() => {
      const samples: Array<{ fit: string; position: string }> = []
      ;(
        window as Window & { __entrySnapshot?: typeof samples }
      ).__entrySnapshot = samples
      const started = performance.now()
      const sample = () => {
        if (
          document.documentElement.matches(
            ':active-view-transition-type(forward)',
          )
        ) {
          const style = getComputedStyle(
            document.documentElement,
            '::view-transition-old(page)',
          )
          samples.push({ fit: style.objectFit, position: style.objectPosition })
        }
        if (performance.now() - started < 500) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.locator('[data-session=entry-session]').click()
    await page.waitForURL('**/console/sessions/entry-session')
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as Window & { __entrySnapshot?: Array<unknown> })
              .__entrySnapshot?.length ?? 0,
        ),
      )
      .toBeGreaterThan(0)
    const samples = await page.evaluate(
      () =>
        (
          window as Window & {
            __entrySnapshot?: Array<{ fit: string; position: string }>
          }
        ).__entrySnapshot ?? [],
    )
    expect(
      samples.every(
        ({ fit, position }) => fit === 'none' && position === '0% 0%',
      ),
    ).toBe(true)
    await context.close()
  })
})
