// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/components/deck/list-skeleton.tsx web/src/components/ui/section-heading.tsx
// covers: web/src/features/ticket-keys.tsx web/src/features/tickets-view.tsx web/src/features/console-activity.tsx
// covers: web/src/features/me-agents.tsx web/src/features/me-repositories.tsx web/src/features/console-usage.tsx
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A skeleton stands where the loaded list will (docs/web-ux.md §8): the
// host's replies are held while the skeleton shows, then released; the
// first section bar and the first row keep their top, and a row whose
// content does not vary with the data keeps its height too.
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

type Case = {
  path: string
  row: string
  section?: string
  /** rows the same height loaded as loading (no wrapping title) */
  sameHeight?: boolean
}
const CASES: Array<Case> = [
  {
    path: 'collab',
    row: 'a[data-ticket]:not([data-nested])',
    section: '[data-ticket-bucket] > div:first-child',
  },
  {
    path: 'activity',
    row: 'section > div.bg-brand-surface > div',
    section: 'section > h2',
  },
  { path: 'me/agents', row: '[data-agent-profile]', sameHeight: true },
  { path: 'me/repositories', row: 'li:has([role=checkbox])', sameHeight: true },
]

const REPOS = [0, 1, 2].map((index) => ({
  root: `/home/u/github/repo-${index}`,
  label: `repo-${index}`,
  agent_profile: 'claude',
  agent_source: 'system',
}))

const box = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return [Math.round(rect.top), Math.round(rect.height)]
    })

async function measure(browser: Browser, item: Case, width: number) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  })
  try {
    const page = await context.newPage()
    let hold = true
    const held: Array<() => void> = []
    await page.routeWebSocket('**/relay/client*', (ws) => {
      const host = ws.connectToServer()
      const actions = new Map<string, string>()
      ws.onMessage((message) => {
        const frame = JSON.parse(String(message)) as {
          id?: string
          action?: string
        }
        if (frame.id && frame.action) actions.set(frame.id, frame.action)
        host.send(message)
      })
      host.onMessage((message) => {
        const frame = JSON.parse(String(message)) as {
          t?: string
          id?: string
          ok?: boolean
          result?: unknown
        }
        let out = message
        // the test host has no repositories: three sample ones
        if (frame.t === 'res' && actions.get(frame.id ?? '') === 'repos')
          out = JSON.stringify({ ...frame, ok: true, result: { repos: REPOS } })
        if (hold && frame.t === 'res') held.push(() => ws.send(out))
        else ws.send(out)
      })
    })
    await page.goto(
      `${base}/zh/console/${item.path}?remote=1&transport=websocket#pair=${token}`,
    )
    await page.locator('[data-skeleton-row]').first().waitFor()
    const loading = {
      section: item.section ? await box(page, '[data-skeleton-section]') : null,
      row: await box(page, '[data-skeleton-row]'),
    }
    hold = false
    held.splice(0).forEach((send) => send())
    await page.locator(item.row).first().waitFor()
    await page
      .locator('[data-skeleton-row]')
      .first()
      .waitFor({ state: 'detached' })
    const loaded = {
      section: item.section ? await box(page, item.section) : null,
      row: await box(page, item.row),
    }
    return { loading, loaded }
  } finally {
    await context.close()
  }
}

describe('Skeletons keep the loaded geometry', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  for (const width of [390, 1400])
    for (const item of CASES)
      it(`${item.path} at ${width}px`, async () => {
        const { loading, loaded } = await measure(browser, item, width)
        expect(loaded.section, 'section bar').toEqual(loading.section)
        expect(loaded.row[0], 'first row top').toBe(loading.row[0])
        if (item.sameHeight)
          expect(loaded.row[1], 'row height').toBe(loading.row[1])
      }, 40_000)
})
