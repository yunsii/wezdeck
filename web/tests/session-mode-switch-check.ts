import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { BrowserContext, Page } from '@playwright/test'
import { expect } from 'vitest'

export async function checkPermissionModeSwitch({
  tmux,
  pane,
  attention,
  log,
  base,
  entry,
  approvedPage,
}: {
  tmux: (...args: Array<string>) => string
  pane: string
  attention: string
  log: string
  base: string
  entry: () => Record<string, unknown>
  approvedPage: () => Promise<{ context: BrowserContext; page: Page }>
}) {
  tmux(
    'set-option',
    '-p',
    '-t',
    pane,
    '@wezdeck_agent_permission_profile',
    'auto',
  )
  writeFileSync(
    attention,
    JSON.stringify({
      entries: { 'restart-s1': { ...entry(), status: 'idle' } },
    }),
  )
  rmSync(log, { force: true })
  const { context, page } = await approvedPage()
  try {
    await page.goto(`${base}/zh/console/sessions/restart-s1`)
    const modeButton = page.getByTestId('status-mode')
    await modeButton.waitFor({ timeout: 15_000 })
    expect((await modeButton.textContent()) ?? '').toContain('Auto')
    await modeButton.click()
    const popover = page.getByTestId('mode-switcher-popover')
    await popover.waitFor({ timeout: 5_000 })
    await popover.getByTestId('mode-option-full-access').click()
    await expect
      .poll(() => page.getByTestId('status-mode').textContent())
      .toContain('完全访问')
    await expect
      .poll(() => {
        try {
          return readFileSync(log, 'utf8')
        } catch {
          return ''
        }
      })
      .toContain('--permission full-access')
  } finally {
    await context.close()
    tmux(
      'set-option',
      '-p',
      '-u',
      '-t',
      pane,
      '@wezdeck_agent_permission_profile',
    )
    writeFileSync(
      attention,
      JSON.stringify({ entries: { 'restart-s1': entry() } }),
    )
    rmSync(log, { force: true })
  }
}
