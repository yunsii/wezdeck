// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-global-search*.tsx
// covers: web/src/features/session-list.tsx web/src/features/session-header.tsx
// covers: native/wezdeck-host/session_catalog*.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chromium } from '@playwright/test'
import { describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const repo = join(import.meta.dirname, '..', '..')

describe.runIf(attention)('Global session search', () => {
  it('finds a task title across worktrees and previews that conversation', async () => {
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
      await page.goto(`${base}/zh/console/sessions?remote=1#pair=${token}`)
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
    } finally {
      await browser.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 45_000)
})
