import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect } from 'vitest'
import { hydrated } from './hydrated'

export async function checkEscapeInterrupt(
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
  await hydrated(page)
  await page.getByTestId('session-actions-button').click()
  await page.getByTestId('session-actions-sheet').waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('session-actions-sheet').waitFor({ state: 'hidden' })
  expect(tmux('capture-pane', '-p', '-t', pane)).not.toContain(notice)

  const composer = page.locator('#session-composer')
  await composer.fill('history fixture unique')
  await composer.press('Control+Enter')
  await expect.poll(() => composer.inputValue()).toBe('')
  await composer.fill('history fi')
  await page.locator('#composer-suggestions').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('form').getByText('已中断', { exact: true }).waitFor()
  expect(await composer.inputValue()).toBe('history fi')
  await page.locator('#composer-suggestions').waitFor({ state: 'hidden' })
  expect(
    await composer.evaluate((node) => document.activeElement === node),
  ).toBe(true)
  await expect
    .poll(() => tmux('capture-pane', '-p', '-t', pane))
    .toContain(notice)

  const agyNotice = '  ⎿  Interrupted · What should Antigravity CLI do instead?'
  tmux(
    'new-session',
    '-d',
    '-s',
    'interrupt-agy',
    'python3',
    '-u',
    '-c',
    `import os, signal, tty\ntty.setcbreak(0)\nsignal.signal(signal.SIGINT, lambda *_: print("${agyNotice}"))\nwhile os.read(0, 1): pass`,
  )
  const agyPane = tmux(
    'display-message',
    '-p',
    '-t',
    'interrupt-agy',
    '#{pane_id}',
  ).trim()
  tmux('set-option', '-p', '-t', agyPane, '@wezterm_agent_profile', 'agy')
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {
        'interrupt-agy': {
          ...session,
          session_id: 'interrupt-agy',
          tmux_session: 'interrupt-agy',
          tmux_pane: agyPane,
          agent_name: 'agy',
          turn_started: Date.now(),
        },
      },
    }),
  )
  await page.goto(`${base}/zh/console/sessions/interrupt-agy`)
  await hydrated(page)
  const agyComposer = page.locator('#session-composer')
  await agyComposer.fill('/c')
  await page
    .locator('#composer-completions')
    .waitFor({ timeout: 8_000 })
    .catch(async () => {
      const state = await page.evaluate(() => ({
        status: document
          .querySelector('[data-activity]')
          ?.getAttribute('data-activity'),
        header: document.querySelector('[data-testid=session-header]')
          ?.textContent,
        input: document
          .querySelector('#session-composer')
          ?.getAttribute('aria-expanded'),
      }))
      throw new Error(`Agy completion missing: ${JSON.stringify(state)}`)
    })
  await page.keyboard.press('Escape')
  await page
    .locator('form')
    .getByText('已中断', { exact: true })
    .waitFor({ timeout: 8_000 })
  expect(await agyComposer.inputValue()).toBe('/c')
  expect(
    await agyComposer.evaluate((node) => document.activeElement === node),
  ).toBe(true)
  await page.locator('#composer-completions').waitFor({ state: 'hidden' })
  await expect
    .poll(() => tmux('capture-pane', '-p', '-t', agyPane))
    .toContain(agyNotice)

  tmux(
    'new-session',
    '-d',
    '-s',
    'interrupt-unconfirmed',
    'python3',
    '-u',
    '-c',
    'import os, signal, tty\ntty.setcbreak(0)\nsignal.signal(signal.SIGINT, lambda *_: None)\nwhile os.read(0, 1): pass',
  )
  const unconfirmedPane = tmux(
    'display-message',
    '-p',
    '-t',
    'interrupt-unconfirmed',
    '#{pane_id}',
  ).trim()
  tmux(
    'set-option',
    '-p',
    '-t',
    unconfirmedPane,
    '@wezterm_agent_profile',
    'agy',
  )
  writeFileSync(
    attention,
    JSON.stringify({
      entries: {
        'interrupt-unconfirmed': {
          ...session,
          session_id: 'interrupt-unconfirmed',
          tmux_session: 'interrupt-unconfirmed',
          tmux_pane: unconfirmedPane,
          agent_name: 'agy',
          turn_started: Date.now(),
        },
      },
    }),
  )
  await page.goto(`${base}/zh/console/sessions/interrupt-unconfirmed`)
  await hydrated(page)
  await page.getByTestId('session-actions-button').click()
  await page.getByRole('button', { name: '中断', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('session-actions-sheet').waitFor({ state: 'hidden' })
  await page.locator('#session-composer').focus()
  await page.keyboard.press('Escape')
  await page.locator('form').getByText('正在中断…').waitFor({ timeout: 3_000 })
  expect(
    await page.locator('form').getByText('已中断', { exact: true }).count(),
  ).toBe(0)
  await page
    .locator('form')
    .getByText('已发送中断请求，Agent 尚未确认。')
    .waitFor({ timeout: 5_000 })
  await page.getByTestId('session-actions-button').click()
  await page.getByRole('button', { name: '中断', exact: true }).waitFor()
}
