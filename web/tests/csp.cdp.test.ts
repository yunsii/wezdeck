// tier: core — a hard cross-cutting scenario; runs in every full gate (docs/remote-access.md "Testing locally")
// covers: web/src/security-headers.ts web/src/server.ts web/src/router.tsx
// covers: web/src/routes/__root.tsx web/src/lib/theme-provider.tsx
// covers: web/src/lib/use-hydrated.ts
// The console under the script-src nonce policy: every script SSR emits
// carries the response's nonce, and the main pages load with no CSP
// violation (report-only fires securitypolicyviolation too, so this holds
// before the policy is enforced) and no hydration error — with every
// remembered preference stored (STORED), which the server cannot see: a
// stored dark theme failed hydration (React #418) on 我的 on every load until
// 2026-12-02. A new remembered preference belongs in STORED.
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const stack = process.env.WEZDECK_TEST_STACK_DIR ?? ''
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''

const PAGES = [
  '/zh/console/sessions',
  '/zh/console/me',
  '/zh/console/me/notifications',
  '/zh/console/host/resources',
  '/zh/console/collab',
]

// non-default values, so a first render that reads them differs from SSR
const STORED: Record<string, string> = {
  'wezdeck-theme': 'dark',
  'wezdeck-caret': 'block',
  'wezdeck-enter-mode': 'send',
  'wezdeck.console-mode': 'remote',
  'wezdeck.session-view': 'inbox',
  'wezdeck-chat-collapse-v1': JSON.stringify({ smoke: true }),
  'wezdeck-session-visits': JSON.stringify({ smoke: 1 }),
}

function reportOnlyNonce(policy: string | null): string {
  return /'nonce-([^']+)'/.exec(policy ?? '')?.[1] ?? ''
}

describe.runIf(stack)('script-src nonce policy', () => {
  let browser: Browser | undefined

  beforeAll(async () => {
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser?.close()
  })

  it("puts this response's nonce on every SSR script, fresh per request", async () => {
    const first = await fetch(`${base}/zh/console/sessions`)
    const second = await fetch(`${base}/zh/console/sessions`)
    const nonce = reportOnlyNonce(
      first.headers.get('content-security-policy-report-only'),
    )
    expect(nonce).not.toBe('')
    expect(
      reportOnlyNonce(
        second.headers.get('content-security-policy-report-only'),
      ),
    ).not.toBe(nonce)
    const html = await first.text()
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1])
    expect(scripts.length).toBeGreaterThan(1)
    for (const attrs of scripts) {
      // same-origin module files are allowed by 'self'; inline ones need it
      if (/\bsrc=/.test(attrs)) continue
      expect(attrs).toContain(`nonce="${nonce}"`)
    }
  })

  it('loads the main pages with no CSP violation or hydration error', async () => {
    if (!browser) throw new Error('browser not launched')
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    await context.addInitScript((stored) => {
      // first load only: later pages see what the app itself wrote back
      if (!localStorage.getItem('wezdeck-theme'))
        for (const [key, value] of Object.entries(stored))
          localStorage.setItem(key, value)
      const seen: Array<string> = []
      ;(window as unknown as { __wdCsp: Array<string> }).__wdCsp = seen
      document.addEventListener('securitypolicyviolation', (e) => {
        seen.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}`)
      })
    }, STORED)
    const page = await context.newPage()
    const errors: Array<string> = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /hydrat|nonce/i.test(msg.text()))
        errors.push(msg.text())
    })
    try {
      for (const path of PAGES) {
        await page.goto(
          `${base}${path}?remote=1#pair=${encodeURIComponent(token)}${roomQuery}`,
        )
        await page.waitForLoadState('networkidle')
        const violations = await page.evaluate(
          () => (window as unknown as { __wdCsp: Array<string> }).__wdCsp,
        )
        expect(violations, path).toEqual([])
      }
      expect(errors).toEqual([])
      // the stored mode survives hydration (not written back as 'system')
      expect(
        await page.evaluate(() => localStorage.getItem('wezdeck-theme')),
      ).toBe('dark')
    } finally {
      await context.close()
    }
  }, 90_000)
})
