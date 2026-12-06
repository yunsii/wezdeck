import type { Page } from '@playwright/test'
import { expect } from 'vitest'

export async function checkAgentPermissionModes(
  page: Page,
  settingsWrites: Array<{
    profile: string
    note: string
    disabled: boolean
    permission?: string
    repo_permission?: { repo: string; permission: string }
  }>,
  optimisticTimeout: number,
) {
  const detail = page.getByTestId('agent-detail')
  await page.locator('[data-agent-profile=grok]').click()
  const permission = detail.getByTestId('agent-permission')
  await permission.waitFor()
  expect(
    await permission
      .getByRole('radio', { name: 'Auto' })
      .getAttribute('aria-checked'),
  ).toBe('true')
  expect(await permission.getByRole('radio').count()).toBe(2)
  await permission.getByRole('radio', { name: '完全访问' }).click()
  await expect.poll(() => settingsWrites.length).toBe(4)
  expect(settingsWrites[3]).toEqual(
    expect.objectContaining({
      profile: 'grok',
      permission: 'full-access',
      note: expect.stringContaining('不能自动处理用户消息队列'),
    }),
  )
  expect(await detail.getByTestId('agent-permission-claude-note').count()).toBe(
    0,
  )
  await page.locator('[data-agent-profile=claude]').click()
  await detail
    .getByTestId('agent-permission')
    .getByRole('radio', { name: '完全访问' })
    .click()
  await detail.getByTestId('agent-permission-claude-note').waitFor()
  await page.locator('[data-agent-profile=agy]').click()
  const repoPerms = detail.getByTestId('agent-repo-permissions')
  await repoPerms.waitFor()
  await repoPerms.getByRole('combobox', { name: /example.*权限模式/ }).click()
  await page.getByRole('option', { name: '完全访问' }).click()
  await expect
    .poll(
      () => repoPerms.getByTestId('agent-repo-permissions-count').textContent(),
      { timeout: optimisticTimeout },
    )
    .toContain('1')
  await expect
    .poll(() =>
      settingsWrites.some(
        (w) =>
          w.profile === 'agy' &&
          w.repo_permission?.repo === '/home/test/example' &&
          w.repo_permission.permission === 'full-access',
      ),
    )
    .toBe(true)
  expect(
    await page.locator('[data-agent-profile=agy]').textContent(),
  ).toContain('1 仓覆盖')
}
