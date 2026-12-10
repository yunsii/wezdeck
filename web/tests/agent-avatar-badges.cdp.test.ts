// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/agent-avatar.tsx web/src/features/repo-avatar.tsx
// covers: web/src/features/session-header-avatar.tsx web/src/features/session-row-lead.tsx
import { chromium } from '@playwright/test'
import { expect, it } from 'vitest'

import { pageWithProfiles } from './agents.fixture'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('renders status, unavailable and backend with equal inset borders', async () => {
  const browser = await chromium.launch()
  const { context, page } = await pageWithProfiles(browser, 1440)
  try {
    await page.emulateMedia({ colorScheme: 'dark' })
    await context.route('**/api/v1/remote/sessions*', (route) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*' },
        json: {
          sessions: [
            {
              id: 'avatar-uniform',
              title: 'Debug session',
              name: 'claude',
              agent: 'claude',
              agent_profile: 'claude_sub2api',
              status: 'running',
              window: 'debug',
              branch: 'main',
              cwd: '/home/test/example',
              repo_root: '/home/test/example',
              worktree: '/home/test/example',
              repo: 'example',
              ts: Date.now(),
              pane_index: 1,
              last_prompt: 'Debugging',
              transcript: true,
              desk_idle_s: 60,
            },
          ],
        },
      }),
    )
    await page.goto(`${base}/zh/console/sessions`)
    // the row leads with its repo; the agent is its corner mark
    const avatar = page
      .locator('[data-session="avatar-uniform"]')
      .getByTestId('repo-avatar')
    await avatar.locator('[data-corner-badge="unavailable"]').waitFor()
    // measured until steady: a row painted before hydration is replaced,
    // and a read in between saw a detached 0 px dot (flaky, 2026-12-10)
    const measure = () =>
      avatar.locator('[data-corner-badge]').evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect()
          const style = getComputedStyle(node)
          return {
            kind: node.getAttribute('data-corner-badge'),
            width: rect.width,
            height: rect.height,
            border: style.borderWidth,
            borderColor: style.borderColor,
            // no outer shadow; the brand plate keeps its own inset edge
            shadow: /\d+px(?! inset)(?:,|$)/.test(
              style.boxShadow.replace(
                /rgba\(0, 0, 0, 0\) 0px 0px 0px 0px/g,
                '',
              ),
            )
              ? style.boxShadow
              : 'none',
          }
        }),
      )
    const strip = (list: Awaited<ReturnType<typeof measure>>) =>
      list.map(({ borderColor, ...badge }) => badge)
    await expect
      .poll(async () => strip(await measure()))
      .toEqual(
        // the unavailable mark takes the backend badge's top-right corner
        (
          [
            ['status', 12],
            ['unavailable', 14],
            ['agent', 18],
          ] as const
        ).map(([kind, px]) => ({
          kind,
          width: px,
          height: px,
          border: '1px',
          shadow: 'none',
        })),
      )
    const badges = await measure()
    expect(new Set(badges.map((badge) => badge.borderColor)).size).toBe(1)
    // the ring is the row's ground: the surface, or the row's ink on the
    // open row (Telegram solid, docs/web-ux.md §3) — the lone row is open
    const ring = await page
      .locator('[data-session="avatar-uniform"]')
      .evaluate((row) =>
        row.hasAttribute('data-selected')
          ? getComputedStyle(row).color
          : getComputedStyle(row.closest('[data-testid=session-chats]')!)
              .backgroundColor,
      )
    expect(badges[0].borderColor).toBe(ring)
    expect(
      await avatar.locator('[data-corner-badge="status"] svg').count(),
    ).toBe(0)
    // the open session's header leads the same way, without the status dot
    const header = page.getByTestId('session-title').getByTestId('repo-avatar')
    await header.waitFor({ timeout: 10_000 })
    expect(await header.getAttribute('data-repo')).toBe('example')
    expect(await header.locator('[data-corner-badge="status"]').count()).toBe(0)
    expect(await header.locator('[data-corner-badge="agent"]').count()).toBe(1)
  } finally {
    await context.close()
    await browser.close()
  }
}, 20_000)
