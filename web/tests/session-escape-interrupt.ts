import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect } from 'vitest'

export async function checkGrokEscapeInterrupt(
  page: Page,
  tmux: (...args: Array<string>) => string,
  session: { tmux_socket: string; status: string; ts: number },
  attention: string,
  base: string,
) {
  const notice = 'Turn cancelled by user in 14s.'
  tmux(
    'new-session',
    '-d',
    '-s',
    'interrupt-grok',
    'python3',
    '-u',
    '-c',
    `import os, signal, tty\ntty.setcbreak(0)\nsignal.signal(signal.SIGINT, lambda *_: print("${notice}"))\nwhile os.read(0, 1): pass`,
  )
  const pane = tmux(
    'display-message',
    '-p',
    '-t',
    'interrupt-grok',
    '#{pane_id}',
  ).trim()
  tmux('set-option', '-p', '-t', pane, '@wezterm_agent_profile', 'grok')
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {
        'interrupt-grok': {
          ...session,
          session_id: 'interrupt-grok',
          tmux_session: 'interrupt-grok',
          tmux_pane: pane,
          agent_name: 'grok',
          turn_started: Date.now(),
        },
      },
    }),
  )
  await page.goto(`${base}/zh/console/sessions/interrupt-grok`)
  await page.getByTestId('session-actions-button').click()
  await page.getByTestId('session-actions-sheet').waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('session-actions-sheet').waitFor({ state: 'hidden' })
  expect(tmux('capture-pane', '-p', '-t', pane)).not.toContain(notice)

  const composer = page.locator('#session-composer')
  await composer.fill('kept draft')
  await page.keyboard.press('Escape')
  await page.locator('form').getByText('已中断', { exact: true }).waitFor()
  expect(await composer.inputValue()).toBe('kept draft')
  expect(
    await composer.evaluate((node) => document.activeElement === node),
  ).toBe(true)
  await expect
    .poll(() => tmux('capture-pane', '-p', '-t', pane))
    .toContain(notice)
}
