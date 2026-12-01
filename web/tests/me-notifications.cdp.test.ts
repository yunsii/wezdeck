// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/me-notifications.tsx web/src/lib/push-client.ts
// covers: web/src/relay/relay-fetch.ts web/src/relay/host-push.ts
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const stack = process.env.WEZDECK_TEST_STACK_DIR ?? ''
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''

const b64url = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64url')

// A device key like web/src/lib/device-key.ts, signing push requests the way
// push-client.ts pushProof does (the relay checks key ↔ id and the signature).
async function pushDevice() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
  const id = Buffer.from(digest.slice(0, 8)).toString('hex')
  const proof = async (action: string, endpoint = '') => {
    const ts = Date.now()
    const message = JSON.stringify({ a: action, d: id, ts, e: endpoint })
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      new TextEncoder().encode(message),
    )
    return { public_key: b64url(raw), ts, sig: b64url(sig) }
  }
  return { id, proof }
}

describe.runIf(stack)('Me › Notifications & /relay/push/* endpoints', () => {
  let browser: Browser | undefined

  beforeAll(async () => {
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser?.close()
  })

  it('gates /relay/push/* with Bearer token, supports subscribe/prefs/unsubscribe, and renders Notifications settings', async () => {
    // 1. Unauthenticated probe is rejected
    const unauth = await fetch(`${base}/relay/push/config`)
    expect(unauth.status).toBe(401)

    const authHeaders = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    }
    const device = await pushDevice()
    const devId = device.id
    const endpoint = 'https://push.example.com/sub/cdp-test'
    const subscription = {
      endpoint,
      keys: { p256dh: 'BTestPubKey', auth: 'TestAuthSecret' },
    }

    // a subscription without the device key's proof is refused
    const unsigned = await fetch(
      `${base}/relay/push/subscribe${room ? `?room=${room}` : ''}`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ device_id: devId, subscription }),
      },
    )
    expect(unsigned.status).toBe(403)

    // 2. Subscribe → status → update prefs → unsubscribe lifecycle on DO storage
    const subRes = await fetch(
      `${base}/relay/push/subscribe${room ? `?room=${room}` : ''}`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          device_id: devId,
          subscription,
          prefs: { session_done: true, session_done_min_s: 180 },
          proof: await device.proof('subscribe', endpoint),
        }),
      },
    )
    expect(subRes.status).toBe(200)

    const statusRes = await fetch(
      `${base}/relay/push/status?device_id=${encodeURIComponent(devId)}${roomQuery}`,
      { headers: authHeaders },
    )
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as {
      subscribed: boolean
      prefs: { session_done: boolean; session_done_min_s: number }
    }
    expect(statusJson.subscribed).toBe(true)
    expect(statusJson.prefs.session_done).toBe(true)
    expect(statusJson.prefs.session_done_min_s).toBe(180)

    const unsubRes = await fetch(
      `${base}/relay/push/unsubscribe${room ? `?room=${room}` : ''}`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          device_id: devId,
          proof: await device.proof('unsubscribe'),
        }),
      },
    )
    expect(unsubRes.status).toBe(200)

    // 3. Notifications page renders cleanly under 我的 › 通知 without hydration errors
    if (!browser) throw new Error('browser not launched')
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      permissions: ['notifications'],
    })
    const page = await context.newPage()
    const pageErrors: Array<string> = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await page.addInitScript(() => {
      Object.defineProperty(Notification, 'permission', {
        get: () => 'granted',
        configurable: true,
      })
      Notification.requestPermission = () => Promise.resolve('granted')
    })
    await page.goto(
      `${base}/zh/console/me/notifications?remote=1#pair=${encodeURIComponent(token)}${roomQuery}`,
    )
    const panel = page.getByTestId('notifications-page')
    await panel.waitFor({ timeout: 20_000 })
    const text = await panel.innerText()
    expect(text).toContain('等待确认或回复')
    expect(text).toContain('拆单提案待批')
    expect(text).toContain('任意端活跃时静默弹窗')
    expect(pageErrors).toEqual([])
    await context.close()
  }, 30_000)
})
