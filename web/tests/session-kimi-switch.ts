import { expect } from 'vitest'
import type { BrowserContext, Page } from '@playwright/test'

export async function checkKimiSwitchFixture(
  tmux: (...args: Array<string>) => string,
  pane: string,
  approvedPage: () => Promise<{ context: BrowserContext; page: Page }>,
  base: string,
) {
  tmux('set-option', '-p', '-t', pane, '@wezterm_agent_profile', 'claude_kimi')
  const { context, page } = await approvedPage()
  try {
    await checkKimiSwitch(page, base)
  } finally {
    await context.close()
    tmux('set-option', '-p', '-u', '-t', pane, '@wezterm_agent_profile')
  }
}

export async function checkKimiSwitch(page: Page, base: string) {
  await page.goto(`${base}/zh/console/sessions/restart-s1`)
  await page.getByTestId('session-actions-button').click()
  await page.getByRole('button', { name: '切换 Agent' }).click()
  // the header leads with the repo; the agent and its backend name it
  expect(
    await page
      .getByTestId('session-header')
      .getByTestId('repo-avatar')
      .getAttribute('title'),
  ).toMatch(/ · Claude · kimi$/)
  await page.locator('[data-handoff=claude]').waitFor()
}
