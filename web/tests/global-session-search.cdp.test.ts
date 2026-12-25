// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-global-search*.tsx
// covers: web/src/features/session-list.tsx web/src/features/session-header.tsx
// covers: native/wezdeck-host/session_catalog*.go native/wezdeck-host/session_search_ask.go
// covers: web/src/features/session-global-search-ask.ts
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chromium } from '@playwright/test'
import { describe, expect, it } from 'vitest'

import { approveDevice } from './approve-device'
import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const repo = join(import.meta.dirname, '..', '..')

describe.runIf(attention && devicesFile)('Global session search', () => {
  it('finds a task title across worktrees, previews it, and asks an agent', async () => {
    const dir = mkdtempSync(join(dirname(attention), 'wd-global-search-'))
    const entries: Record<string, Record<string, unknown>> = {}
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ]
    for (const [index, id] of ids.entries()) {
      const cwd = join(dir, `repo-${index}`)
      mkdirSync(cwd)
      execFileSync('git', ['-C', cwd, 'init', '-q'])
      const path = join(dir, `rollout-2026-11-29T00-00-00-${id}.jsonl`)
      writeFileSync(
        path,
        JSON.stringify({
          type: 'session_meta',
          payload: { id, cwd, source: 'cli' },
        }) + '\n',
      )
      entries[`codex:${id}`] = {
        key: `codex:${id}`,
        id,
        agent: 'codex',
        profile: 'codex',
        cwd,
        worktree: cwd,
        repo_root: cwd,
        repo_label: `repo-${index}`,
        path,
        title: index === 0 ? '检查资源图' : '检查会话列表',
        tasks:
          index === 0
            ? [
                { text: '修复资源阈值刻度', at: 100 },
                { text: '核对两块硬盘', at: 200 },
              ]
            : [{ text: '调整列表顺序', at: 300 }],
        task_kind: 'titles',
        at: Date.now() - index * 1000,
      }
    }
    writeFileSync(attention, JSON.stringify({ entries: {}, recent: [] }))
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    writeFileSync(
      attention + '.catalog.json',
      JSON.stringify({
        version: 1,
        indexed_at: Date.now(),
        entries,
      }),
    )
    execFileSync(
      join(repo, 'scripts/dev/remote-test-stack.sh'),
      ['restart-relay'],
      {
        env: process.env,
      },
    )
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        locale: 'zh-CN',
      })
      // 让 agent 找 is a write: an approved device
      await approveDevice(page)
      await page.goto(`${base}/zh/console/sessions`)
      await hydrated(page)
      await page.getByTestId('chat-search').click()
      const sheet = page.getByTestId('global-session-search')
      await sheet.waitFor()
      expect(await sheet.getAttribute('data-fullscreen')).toBe('true')
      const input = page.getByTestId('global-session-search-input')
      await expect
        .poll(() =>
          input.evaluate((element) => document.activeElement === element),
        )
        .toBe(true)
      await input.fill('资源阈值')
      await page.locator(`[data-search-session="${ids[0]}"]`).waitFor()
      expect(
        await page.locator(`[data-search-session="${ids[1]}"]`).count(),
      ).toBe(0)
      await page.locator(`[data-search-session="${ids[0]}"]`).click()
      await page.getByText('修复资源阈值刻度').waitFor()
      await page.getByText('核对两块硬盘').waitFor()
      expect(
        await page.getByRole('button', { name: '恢复此会话' }).count(),
      ).toBe(1)
      // icon beside its label, both centred (2026-12-25: the icon sat above it)
      const offsets = await page
        .getByRole('button', { name: '恢复此会话' })
        .evaluate((button) => {
          const mid = (r: DOMRect) => r.top + r.height / 2
          const label = document.createRange()
          label.selectNodeContents(button.lastChild!)
          const text = label.getBoundingClientRect()
          const icon = button.querySelector('svg')!.getBoundingClientRect()
          const centre = mid(button.getBoundingClientRect())
          return {
            icon: Math.abs(mid(icon) - centre),
            text: Math.abs(mid(text) - centre),
            gap: text.left - icon.right,
          }
        })
      expect(offsets.icon).toBeLessThan(2)
      expect(offsets.text).toBeLessThan(2)
      expect(offsets.gap).toBeGreaterThan(0)
      expect(offsets.gap).toBeLessThan(20)
      if (process.env.WEZDECK_SHOT)
        await page.screenshot({ path: process.env.WEZDECK_SHOT })
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.keyboard.press('/')
      await sheet.waitFor()
      expect(await sheet.getAttribute('data-fullscreen')).toBeNull()
      expect(
        await sheet.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true)

      // 让 agent 找: Ctrl+Enter hands the words to the host's agent (the
      // stack's stand-in picks the newest), whose pick says why
      await input.fill('pollo 那个升级的会话')
      await page.getByTestId('session-search-ask').waitFor()
      await input.press('Control+Enter')
      await page
        .locator('[data-testid=session-search-ask-results][data-stage=done]')
        .waitFor({ timeout: 15_000 })
      await page
        .getByTestId('session-search-why')
        .getByText('fake agent')
        .waitFor()
      await page.locator(`[data-search-session="${ids[0]}"]`).click()
      await page.getByText('核对两块硬盘').waitFor()
    } finally {
      await browser.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)
})
