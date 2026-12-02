// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/me-agents.tsx
// covers: web/src/features/me-agent-detail.tsx
// covers: web/src/features/agent-profiles.ts
// covers: web/src/features/copy-reference.tsx
// covers: native/wezdeck-host/agent_profiles.go
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WRITE_DELAY_MS, pageWithProfiles } from './agents.fixture'

// sooner than the mocked host answers: what shows by then is optimistic
const OPTIMISTIC = { timeout: WRITE_DELAY_MS / 2 }

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

// Agent settings cases share one mocked Runtime contract.
// eslint-disable-next-line max-lines-per-function
describe('Agent settings layout', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('shows and updates the resolved agent for a repository', async () => {
    const { context, page, repoWrites } = await pageWithProfiles(browser, 1440)
    await page.goto(`${base}/zh/console/me/repositories`)
    const row = page.getByTestId('repositories-page').getByRole('listitem')
    await row.waitFor()
    expect(
      await row.getByTestId('agent-avatar').first().getAttribute('data-agent'),
    ).toBe('codex')
    expect(
      await row
        .getByRole('combobox', { name: /example.*默认智能体/ })
        .textContent(),
    ).toContain('Codex')
    await row.getByRole('combobox', { name: /example.*默认智能体/ }).click()
    await page.getByRole('option', { name: 'Grok' }).click()
    await expect.poll(() => repoWrites.length).toBe(1)
    expect(repoWrites[0]).toEqual(
      expect.objectContaining({
        repo: '/home/test/example',
        profile: 'grok',
        client_op: expect.any(String),
      }),
    )
    await expect
      .poll(() =>
        row.getByTestId('agent-avatar').first().getAttribute('data-agent'),
      )
      .toBe('grok')
    expect(await row.getByText('按仓库设置').count()).toBe(1)
    await page.goto(`${base}/zh/console/sessions/new`)
    const view = page.getByTestId('new-session-view')
    await view.waitFor()
    await expect.poll(() => view.getByText('系统默认: Codex').count()).toBe(1)
    await expect
      .poll(() =>
        view
          .getByTestId('new-session-header')
          .getByTestId('agent-avatar')
          .getAttribute('data-agent'),
      )
      .toBe('grok')
    const agent = view.getByRole('combobox', { name: '智能体' })
    await agent.click()
    await page.getByRole('option', { name: 'Codex' }).click()
    await expect
      .poll(() =>
        view
          .getByTestId('new-session-header')
          .getByTestId('agent-avatar')
          .getAttribute('data-agent'),
      )
      .toBe('codex')
    await context.close()
  }, 45_000)

  it('keeps repository settings usable on a phone width', async () => {
    const { context, page } = await pageWithProfiles(browser, 390)
    await page.goto(`${base}/zh/console/me/repositories`)
    const row = page.getByTestId('repositories-page').getByRole('listitem')
    await row.waitFor()
    expect(
      await row
        .getByRole('combobox', { name: /example.*默认智能体/ })
        .isVisible(),
    ).toBe(true)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    await context.close()
  }, 45_000)

  it('switches multiple repositories in one write and clears them together', async () => {
    const { context, page, repoWrites } = await pageWithProfiles(
      browser,
      390,
      false,
      false,
      true,
    )
    await page.goto(`${base}/zh/console/me/repositories`)
    const rows = page.getByTestId('repositories-page').getByRole('listitem')
    await expect.poll(() => rows.count()).toBe(2)
    await page.getByRole('checkbox', { name: '选择仓库 example' }).check()
    await page.getByRole('checkbox', { name: '选择仓库 other' }).check()
    await page.getByRole('combobox', { name: '所选仓库的智能体' }).click()
    await page.getByRole('option', { name: 'Grok' }).click()
    await page.getByRole('button', { name: '应用到所选仓库 (2)' }).click()
    await expect.poll(() => repoWrites.length).toBe(1)
    expect(repoWrites[0]).toEqual(
      expect.objectContaining({
        repos: ['/home/test/example', '/home/test/other'],
        profile: 'grok',
        client_op: expect.any(String),
      }),
    )
    await expect
      .poll(() =>
        Promise.all(
          [0, 1].map((index) =>
            rows
              .nth(index)
              .getByTestId('agent-avatar')
              .first()
              .getAttribute('data-agent'),
          ),
        ),
      )
      .toEqual(['grok', 'grok'])
    await page.getByRole('checkbox', { name: '全选' }).check()
    await page.getByRole('combobox', { name: '所选仓库的智能体' }).click()
    await page.getByRole('option', { name: '系统默认 · Codex' }).click()
    await page.getByRole('button', { name: '应用到所选仓库 (2)' }).click()
    await expect.poll(() => repoWrites.length).toBe(2)
    expect(repoWrites[1]).toEqual(
      expect.objectContaining({
        repos: ['/home/test/example', '/home/test/other'],
        profile: '',
        client_op: expect.any(String),
      }),
    )
    await expect
      .poll(() =>
        Promise.all(
          [0, 1].map((index) =>
            rows
              .nth(index)
              .getByTestId('agent-avatar')
              .first()
              .getAttribute('data-agent'),
          ),
        ),
      )
      .toEqual(['codex', 'codex'])
    await context.close()
  }, 45_000)

  it('requires an explicit agent when repository settings are unreadable', async () => {
    const { context, page } = await pageWithProfiles(browser, 390, false, true)
    await page.goto(`${base}/zh/console/sessions/new`)
    const view = page.getByTestId('new-session-view')
    await view.waitFor()
    await view.getByRole('alert').getByText('仓库智能体设置无法读取').waitFor()
    expect(
      await view.getByRole('button', { name: '创建会话' }).isDisabled(),
    ).toBe(true)
    await view.getByRole('combobox', { name: '智能体' }).click()
    await page.getByRole('option', { name: 'Codex' }).click()
    expect(
      await view
        .getByTestId('new-session-header')
        .getByTestId('agent-avatar')
        .getAttribute('data-agent'),
    ).toBe('codex')
    await page.goto(`${base}/zh/console/me/repositories`)
    await page.getByTestId('repositories-page').getByRole('alert').waitFor()
    expect(
      await page
        .getByRole('combobox', { name: /example.*默认智能体/ })
        .isDisabled(),
    ).toBe(true)
    await context.close()
  }, 45_000)

  it('desktop keeps a detail column while switching profiles and saves the selected model', async () => {
    const { context, page, writes } = await pageWithProfiles(
      browser,
      1440,
      true,
    )
    const detail = page.getByTestId('agent-detail')
    await detail.waitFor()
    const gap = await page.evaluate(() => {
      const second = document.querySelector('.vt-split-list')!
      const third = document.querySelector('[data-agent-profile]')!
      return (
        third.getBoundingClientRect().left -
        second.getBoundingClientRect().right
      )
    })
    expect(gap).toBeLessThanOrEqual(1)
    // Disabled agents are folded behind a toggle by default; enabled first row is selected.
    expect(await page.locator('[data-agent-profile=claude]').count()).toBe(0)
    const disabledToggle = page.getByRole('button', {
      name: '不可用智能体（2）',
    })
    await disabledToggle.waitFor()
    expect(await disabledToggle.getAttribute('aria-expanded')).toBe('false')
    expect(await detail.locator('h2').textContent()).toBe('Claude · Kimi')
    // the row summary: name · 默认, model · permission, remaining quota
    const codexRow = page.locator('[data-agent-profile=codex]')
    expect(await codexRow.getByTestId('agent-default-badge').count()).toBe(1)
    expect(await codexRow.getByTestId('agent-summary').textContent()).toBe(
      'gpt-6.2-sol · Auto',
    )
    await expect
      .poll(() =>
        codexRow
          .getByTestId('agent-quota-chip')
          .textContent()
          .catch(() => ''),
      )
      .toBe('7d 剩 18%')
    expect(
      await page
        .locator('[data-agent-profile=grok]')
        .getByTestId('agent-quota-chip')
        .count(),
    ).toBe(0)
    await disabledToggle.click()
    expect(await disabledToggle.getAttribute('aria-expanded')).toBe('true')
    expect(
      await page
        .locator('[data-agent-profile=claude_sub2api] span.truncate')
        .first()
        .evaluate((label) => label.scrollWidth <= label.clientWidth),
    ).toBe(true)
    // a quota error outranks everything else in the row
    expect(
      await page
        .locator('[data-agent-profile=claude_sub2api]')
        .getByTestId('agent-quota-chip')
        .textContent(),
    ).toBe('额度受限')
    await page.locator('[data-agent-profile=claude_kimi]').click()
    await detail.getByTestId('agent-detail-copy-reference').click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(
        '[wezdeck 智能体] Claude · Kimi\nagent_profile: claude_kimi\nmodel: kimi-k3[1m]',
      )
    expect(await detail.getByTestId('agent-quota-none').count()).toBe(1)
    expect(
      await page
        .locator('[data-agent-profile=agy]')
        .locator('[data-testid="agent-avatar"][data-agent="agy"] img')
        .evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
    ).toBe(true)
    const before = await detail.boundingBox()
    expect(before?.width).toBeGreaterThan(300)
    if (process.env.WEZDECK_VISUAL_SHOTS)
      await page.screenshot({ path: '/tmp/wezdeck-agents-desktop.png' })
    for (const id of ['claude', 'claude_sub2api', 'grok', 'agy']) {
      await page.locator(`[data-agent-profile=${id}]`).click()
      await expect.poll(() => detail.locator('h2').count()).toBe(1)
      expect(
        await detail.getByRole('textbox', { name: '模型 ID' }).count(),
      ).toBe(1)
    }
    await page.locator('[data-agent-profile=claude_sub2api]').click()
    expect(
      await detail.getByRole('textbox', { name: '模型 ID' }).inputValue(),
    ).toBe('gateway-model')
    const quota = detail.getByTestId('agent-quota')
    expect(await quota.textContent()).toContain('3 次请求 · $0.20')
    expect(await quota.textContent()).toContain('No active subscription')
    expect(await quota.textContent()).toContain('来自网关用量接口')
    expect(await detail.getByText('••••••••1234').count()).toBe(1)
    await page.locator('[data-agent-profile=grok]').click()
    expect(
      await detail.getByRole('textbox', { name: '模型 ID' }).inputValue(),
    ).toBe('grok-4.5')
    await page.locator('[data-agent-profile=claude_kimi]').click()
    expect(await detail.getByText('••••••••5678').count()).toBe(1)
    expect(await detail.getByLabel('更换 API 密钥').inputValue()).toBe('')
    await page.locator('[data-agent-profile=codex]').click()
    await expect.poll(() => detail.locator('h2').textContent()).toBe('Codex')
    const after = await detail.boundingBox()
    expect(after?.x).toBe(before?.x)
    expect(after?.width).toBe(before?.width)
    expect(
      await detail.getByRole('textbox', { name: '模型 ID' }).inputValue(),
    ).toBe('gpt-6.2-sol')
    await detail.getByRole('textbox', { name: '模型 ID' }).fill('gpt-6.2-astra')
    await detail.getByRole('button', { name: '保存', exact: true }).click()
    // optimistic: the override shows without waiting for the host
    await expect
      .poll(() => detail.getByText('受管模型覆盖').count(), OPTIMISTIC)
      .toBe(1)
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0]).toEqual(
      expect.objectContaining({
        profile: 'codex',
        model: 'gpt-6.2-astra',
        client_op: expect.any(String),
      }),
    )
    await expect.poll(() => detail.getByText('受管模型覆盖').count()).toBe(1)
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    )
    await page.keyboard.press('y')
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('agent_profile: codex\nmodel: gpt-6.2-astra')
    // j / k walk the visible rows (disabled ones are expanded here)
    await page.keyboard.press('j')
    await expect
      .poll(() => detail.locator('h2').textContent())
      .not.toBe('Codex')
    await page.keyboard.press('k')
    await expect.poll(() => detail.locator('h2').textContent()).toBe('Codex')
    await context.close()
  })

  it('phone opens one profile detail and returns to the list', async () => {
    const { context, page, settingsWrites } = await pageWithProfiles(
      browser,
      390,
    )
    if (process.env.WEZDECK_VISUAL_SHOTS)
      await page.screenshot({ path: '/tmp/wezdeck-agents-mobile-list.png' })
    expect(
      await page
        .locator('[data-agent-profile=agy]')
        .locator('[data-testid="agent-avatar"][data-agent="agy"] img')
        .evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
    ).toBe(true)
    expect(await page.getByTestId('agent-detail').isVisible()).toBe(false)
    await page.locator('[data-agent-profile=claude_kimi]').click()
    await page.getByTestId('agent-detail').waitFor({ state: 'visible' })
    await page
      .getByTestId('agent-detail')
      .getByTestId('agent-detail-copy-reference')
      .click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('agent_profile: claude_kimi')
    expect(
      await page.evaluate(() => navigator.clipboard.readText()),
    ).not.toContain('5678')
    if (process.env.WEZDECK_VISUAL_SHOTS)
      await page.screenshot({ path: '/tmp/wezdeck-agents-mobile.png' })
    await page
      .getByTestId('agent-detail')
      .getByTestId('agent-profile-note')
      .fill('Kimi 用于交互会话')
    await page
      .getByTestId('agent-detail')
      .getByTestId('agent-profile-settings-save')
      .click()
    await expect.poll(() => settingsWrites.length).toBe(1)
    expect(settingsWrites[0]).toEqual(
      expect.objectContaining({
        profile: 'claude_kimi',
        note: 'Kimi 用于交互会话',
        disabled: false,
        client_op: expect.any(String),
      }),
    )
    expect(
      await page
        .getByTestId('agent-detail')
        .getByLabel('Kimi API 密钥')
        .count(),
    ).toBe(1)
    // the open agent is the URL hash: the system back returns to the list
    expect(new URL(page.url()).hash).toBe('#claude_kimi')
    await page.goBack()
    await page.locator('[data-agent-profile=codex]').waitFor()
    expect(await page.getByTestId('agent-detail').isVisible()).toBe(false)
    expect(new URL(page.url()).hash).toBe('')
    await context.close()
  })

  it('tablet opens one agent detail at a time and returns to its list', async () => {
    const { context, page } = await pageWithProfiles(browser, 900)
    const index = () => page.evaluate<number>('history.state.__TSR_index')
    const before = await index()
    await page.locator('[data-agent-profile=codex]').click()
    await page.getByTestId('agent-detail').waitFor()
    expect(await index()).toBe(before + 1)
    // header back pops the pick's entry (a replace left a dead back press)
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await page.locator('[data-agent-profile=codex]').waitFor()
    expect(new URL(page.url()).hash).toBe('')
    expect(await index()).toBe(before)
    await context.close()
  })

  it('edits notes and disabled state without hiding profiles or copying keys', async () => {
    const { context, page, settingsWrites, repoWrites } =
      await pageWithProfiles(browser, 1280, true)
    const detail = page.getByTestId('agent-detail')
    await page.getByRole('button', { name: '不可用智能体（2）' }).click()
    await page.locator('[data-agent-profile=claude]').click()
    expect(await detail.getByTestId('agent-profile-note').inputValue()).toBe(
      '当前不可用',
    )
    expect(
      await detail.getByRole('checkbox', { name: '停用此 Agent' }).isChecked(),
    ).toBe(true)
    await page.locator('[data-agent-profile=grok]').click()
    expect(
      await detail.getByTestId('agent-profile-note').inputValue(),
    ).toContain('不能自动处理用户消息队列')
    await page.locator('[data-agent-profile=codex]').click()
    // the checkbox writes on its own, applied at once
    await detail.getByRole('checkbox', { name: '停用此 Agent' }).click()
    await expect
      .poll(
        () =>
          page
            .locator('[data-agent-profile=codex]')
            .getByTestId('agent-summary')
            .textContent(),
        OPTIMISTIC,
      )
      .toBe('已停用')
    await expect.poll(() => settingsWrites.length).toBe(1)
    expect(settingsWrites[0]).toEqual(
      expect.objectContaining({
        profile: 'codex',
        note: '',
        disabled: true,
        client_op: expect.any(String),
      }),
    )
    // a refused write shows at once, then rolls back with a toast
    const codexRow = page.locator('[data-agent-profile=codex]')
    await detail.getByTestId('agent-profile-note').fill('__fail__')
    await detail.getByTestId('agent-profile-settings-save').click()
    await expect
      .poll(() => codexRow.textContent(), OPTIMISTIC)
      .toContain('__fail__')
    await page.getByText(/可用性和备注没有保存成功/).waitFor()
    await expect.poll(() => codexRow.textContent()).not.toContain('__fail__')
    await detail.getByTestId('agent-profile-note').fill('用于交互和队列')
    await detail.getByTestId('agent-profile-settings-save').click()
    await expect.poll(() => settingsWrites.length).toBe(3)
    expect(settingsWrites[2]).toEqual(
      expect.objectContaining({
        profile: 'codex',
        note: '用于交互和队列',
        disabled: true,
      }),
    )
    await expect
      .poll(() => page.locator('[data-agent-profile=codex]').textContent())
      .toContain('用于交互和队列')
    await detail.getByTestId('agent-detail-copy-reference').click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain(
        'agent_profile: codex\nmodel: gpt-6.2-sol\ndisabled: true\nnote: 用于交互和队列',
      )
    const systemDefault = page.getByRole('combobox', { name: '系统默认' })
    await systemDefault.click()
    const agyOpt = page.getByRole('option', { name: 'Antigravity' })
    await agyOpt.waitFor()
    expect(await agyOpt.getByTestId('agent-avatar').count()).toBe(1)
    const options = await page.getByRole('option').allTextContents()
    expect(
      options.some((o) => ['Codex', 'Claude', 'Claude · sub2api'].includes(o)),
    ).toBe(false)
    await agyOpt.click()
    await expect.poll(() => repoWrites.length).toBe(1)
    expect(repoWrites[0]).toEqual(
      expect.objectContaining({
        scope: 'system',
        profile: 'agy',
        client_op: expect.any(String),
      }),
    )
    // per-agent permission mode: saved with the stored note, Claude warns
    // about its one-time terminal confirmation
    const detail2 = page.getByTestId('agent-detail')
    await page.locator('[data-agent-profile=grok]').click()
    const permission = detail2.getByTestId('agent-permission')
    await permission.waitFor()
    // unset is auto: no machine-level default any more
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
    expect(
      await detail2.getByTestId('agent-permission-claude-note').count(),
    ).toBe(0)
    await page.locator('[data-agent-profile=claude]').click()
    await detail2
      .getByTestId('agent-permission')
      .getByRole('radio', { name: '完全访问' })
      .click()
    await detail2.getByTestId('agent-permission-claude-note').waitFor()
    await context.close()
  })
})
