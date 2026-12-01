// Durable Object storage & delivery helpers for Web Push subscriptions.
// Kept separate from host-relay.ts so HostRelay stays compact and focused.
import { logRelayEvent } from './auth'
import {
  DEFAULT_PUSH_PREFS,
  base64UrlDecode,
  evaluatePushDelivery,
  normalizePushPrefs,
  sendWebPush,
} from './web-push'
import type { PushEmitEvent, StoredPushSub, VapidConfig } from './web-push'

const PUSH_PREFIX = 'push_sub:'
// Who may get a push, as the host last said (push.emit / hello `devices`):
// a subscription needs only the shared client token, so approval and revoke
// reach notifications here. The DO's own host_offline push uses this copy.
const PUSH_DEVICES_KEY = 'push_approved_devices'
// The client-token tag the stored subscriptions were made under: a rotation
// drops them all (a leaked token's subscriptions must not outlive it).
const PUSH_TAG_KEY = 'push_token_tag'
// A device id is sha256(device public key)[:8] hex (web/src/lib/device-key.ts).
const DEVICE_ID_RE = /^[0-9a-f]{16}$/
const MAX_PUSH_SUBS = 16
const PROOF_SKEW_MS = 2 * 60_000

export type PushEnv = {
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
}

function readVapid(env: PushEnv): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? ''
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? ''
  if (!publicKey || !privateKey) return null
  return {
    publicKey,
    privateKey,
    subject: env.VAPID_SUBJECT?.trim() || 'mailto:ops@wezdeck.yuns.love',
  }
}

/** Drops every subscription made under a client token that was rotated. */
export async function resetPushOnRotation(
  storage: DurableObjectStorage,
  tag: string,
): Promise<void> {
  const stored = await storage.get<string>(PUSH_TAG_KEY)
  if (stored === tag) return
  if (stored !== undefined) {
    const entries = await storage.list({ prefix: PUSH_PREFIX })
    await storage.delete([...entries.keys()])
    logRelayEvent('push_reset', {
      reason: 'token_rotated',
      dropped: entries.size,
    })
  }
  await storage.put(PUSH_TAG_KEY, tag)
}

/** Stores the host's approved device list when a frame carries one. */
export async function rememberApprovedDevices(
  frame: Record<string, unknown>,
  storage: DurableObjectStorage,
): Promise<string[] | undefined> {
  if (!Array.isArray(frame.devices)) return undefined
  const devices = frame.devices.filter(
    (id): id is string => typeof id === 'string' && DEVICE_ID_RE.test(id),
  )
  await storage.put(PUSH_DEVICES_KEY, devices)
  return devices
}

/**
 * Proof that the caller holds the device key the id names: id ==
 * sha256(public key)[:8] and an ECDSA P-256 signature over
 * {a: action, d: device id, ts, e: endpoint} within two minutes. Without it
 * anyone with the shared token could take over or cancel another device's
 * notifications by naming its id.
 */
export async function verifyPushProof(
  action: string,
  deviceId: string,
  endpoint: string,
  proof: unknown,
  now = Date.now(),
): Promise<boolean> {
  if (!proof || typeof proof !== 'object') return false
  const { public_key: publicKey, ts, sig } = proof as Record<string, unknown>
  if (typeof publicKey !== 'string' || typeof sig !== 'string') return false
  if (typeof ts !== 'number' || Math.abs(now - ts) > PROOF_SKEW_MS) return false
  try {
    const raw = new Uint8Array(base64UrlDecode(publicKey))
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
    const id = [...digest.slice(0, 8)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
    if (id !== deviceId) return false
    const key = await crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    const message = JSON.stringify({ a: action, d: deviceId, ts, e: endpoint })
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      new Uint8Array(base64UrlDecode(sig)),
      new TextEncoder().encode(message),
    )
  } catch {
    return false
  }
}

export async function handlePushHttp(
  request: Request,
  storage: DurableObjectStorage,
  env: PushEnv,
  tokenTag: string,
): Promise<Response> {
  const url = new URL(request.url)
  const action = url.pathname.slice('/push/'.length)
  const vapid = readVapid(env)
  await resetPushOnRotation(storage, tokenTag)

  if (action === 'status' && request.method === 'GET') {
    const deviceId = url.searchParams.get('device_id')?.trim() ?? ''
    const mine = DEVICE_ID_RE.test(deviceId)
      ? await storage.get<StoredPushSub>(`${PUSH_PREFIX}${deviceId}`)
      : undefined
    return Response.json({
      ok: true,
      enabled: Boolean(vapid),
      subscribed: Boolean(mine),
      prefs: mine ? normalizePushPrefs(mine.prefs) : DEFAULT_PUSH_PREFS,
    })
  }

  let body: Record<string, unknown> = {}
  try {
    body = await request.json<Record<string, unknown>>()
  } catch {
    return Response.json({ ok: false, error: 'invalid json' }, { status: 400 })
  }

  const deviceId =
    typeof body.device_id === 'string' ? body.device_id.trim() : ''
  if (!DEVICE_ID_RE.test(deviceId)) {
    return Response.json(
      { ok: false, error: 'invalid device_id' },
      { status: 400 },
    )
  }
  const key = `${PUSH_PREFIX}${deviceId}`
  const subscription = body.subscription as
    { endpoint?: string; keys?: { p256dh?: string; auth?: string } } | undefined
  const endpoint =
    typeof subscription?.endpoint === 'string'
      ? subscription.endpoint.trim()
      : ''
  if (!(await verifyPushProof(action, deviceId, endpoint, body.proof))) {
    logRelayEvent('push_denied', { device_id: deviceId, action })
    return Response.json(
      { ok: false, error: 'device key proof missing or invalid' },
      { status: 403 },
    )
  }

  if (action === 'subscribe' && request.method === 'POST') {
    const p256dh =
      typeof subscription?.keys?.p256dh === 'string'
        ? subscription.keys.p256dh.trim()
        : ''
    const auth =
      typeof subscription?.keys?.auth === 'string'
        ? subscription.keys.auth.trim()
        : ''
    if (!endpoint.startsWith('https://') || !p256dh || !auth) {
      return Response.json(
        { ok: false, error: 'invalid push subscription' },
        { status: 400 },
      )
    }
    const existing = await storage.get<StoredPushSub>(key)
    if (!existing) {
      const entries = await storage.list({ prefix: PUSH_PREFIX })
      if (entries.size >= MAX_PUSH_SUBS) {
        logRelayEvent('push_denied', {
          device_id: deviceId,
          action,
          reason: 'full',
        })
        return Response.json(
          { ok: false, error: 'too many push subscriptions' },
          { status: 429 },
        )
      }
    }
    const prefs = body.prefs
      ? normalizePushPrefs(body.prefs)
      : (existing?.prefs ?? DEFAULT_PUSH_PREFS)
    const record: StoredPushSub = {
      device_id: deviceId,
      endpoint,
      keys: { p256dh, auth },
      prefs,
      updated_at: Date.now(),
      ua: (request.headers.get('user-agent') ?? '').slice(0, 120),
    }
    await storage.put(key, record)
    logRelayEvent('push_subscribed', { device_id: deviceId })
    return Response.json({ ok: true, subscribed: true, prefs })
  }

  if (action === 'unsubscribe' && request.method === 'POST') {
    await storage.delete(key)
    logRelayEvent('push_unsubscribed', { device_id: deviceId })
    return Response.json({ ok: true, subscribed: false })
  }

  if (action === 'prefs' && request.method === 'POST') {
    const existing = await storage.get<StoredPushSub>(key)
    if (!existing) {
      return Response.json(
        { ok: false, error: 'device not subscribed' },
        { status: 404 },
      )
    }
    const prefs = normalizePushPrefs({
      ...existing.prefs,
      ...(body.prefs as object),
    })
    await storage.put(key, { ...existing, prefs, updated_at: Date.now() })
    return Response.json({ ok: true, prefs })
  }

  if (action === 'test' && request.method === 'POST') {
    if (!vapid) {
      return Response.json(
        { ok: false, error: 'VAPID keys not configured on relay' },
        { status: 503 },
      )
    }
    const sub = await storage.get<StoredPushSub>(key)
    if (!sub) {
      return Response.json(
        { ok: false, error: 'device not subscribed' },
        { status: 404 },
      )
    }
    const result = await sendWebPush(
      sub,
      {
        title: 'WezDeck 测试通知',
        body: '推送通道正常：会话待确认与工单关键节点将实时触达此设备。',
        tag: 'wezdeck:test',
        url: '/console/me/notifications',
      },
      vapid,
      { urgency: 'high', ttl: 300 },
    )
    if (result.gone) {
      await storage.delete(key)
      logRelayEvent('push_pruned', {
        device_id: deviceId,
        status: result.status,
      })
    }
    logRelayEvent('push_test', {
      device_id: deviceId,
      ok: result.ok,
      status: result.status,
    })
    return Response.json(
      { ok: result.ok, status: result.status, error: result.error },
      { status: result.ok ? 200 : 502 },
    )
  }

  return Response.json({ ok: false, error: 'not found' }, { status: 404 })
}

export async function dispatchPushEmit(
  frame: Record<string, unknown>,
  storage: DurableObjectStorage,
  env: PushEnv,
  focusedByDevice: Map<string, Set<string>>,
  tokenTag: string,
): Promise<void> {
  await resetPushOnRotation(storage, tokenTag)
  const approved = new Set(
    (await rememberApprovedDevices(frame, storage)) ??
      (await storage.get<string[]>(PUSH_DEVICES_KEY)) ??
      [],
  )
  const vapid = readVapid(env)
  if (!vapid) return
  const kind = String(frame.kind ?? '') as PushEmitEvent['kind']
  const event: PushEmitEvent = {
    event_id: String(frame.event_id ?? ''),
    kind,
    tag: String(frame.tag ?? 'wezdeck'),
    url: String(frame.url ?? '/console/sessions'),
    title: String(frame.title ?? 'WezDeck'),
    body: String(frame.body ?? ''),
    badge: typeof frame.badge === 'number' ? frame.badge : undefined,
    silent: frame.silent === true,
    desk_active: frame.desk_active === true,
    turn_elapsed_s:
      typeof frame.turn_elapsed_s === 'number'
        ? frame.turn_elapsed_s
        : undefined,
    target_path:
      typeof frame.target_path === 'string' ? frame.target_path : undefined,
  }

  const entries = await storage.list<StoredPushSub>({ prefix: PUSH_PREFIX })
  if (entries.size === 0) return

  const anyDeviceForeground = focusedByDevice.size > 0
  let sent = 0
  let suppressed = 0
  let pruned = 0

  let unapproved = 0
  await Promise.all(
    [...entries.entries()].map(async ([storageKey, sub]) => {
      if (!approved.has(sub.device_id)) {
        unapproved++
        return
      }
      const focused = focusedByDevice.get(sub.device_id) ?? new Set<string>()
      const decision = evaluatePushDelivery(
        sub,
        event,
        focused,
        anyDeviceForeground,
      )
      if (!decision.deliver) {
        suppressed++
        return
      }
      const urgency =
        decision.silent || event.kind === 'session_done' ? 'normal' : 'high'
      try {
        const res = await sendWebPush(
          sub,
          {
            title: event.title,
            body: event.body,
            tag: event.tag,
            url: event.url,
            badge: event.badge,
            silent: decision.silent,
          },
          vapid,
          { urgency, ttl: 3600 },
        )
        if (res.ok) {
          sent++
        } else if (res.gone) {
          pruned++
          await storage.delete(storageKey)
          logRelayEvent('push_pruned', {
            device_id: sub.device_id,
            status: res.status,
          })
        } else {
          logRelayEvent('push_error', {
            device_id: sub.device_id,
            status: res.status,
            kind: event.kind,
          })
        }
      } catch (err) {
        logRelayEvent('push_error', {
          device_id: sub.device_id,
          kind: event.kind,
          err: err instanceof Error ? err.message : String(err),
        })
      }
    }),
  )

  logRelayEvent('push_sent', {
    event_id: event.event_id,
    kind: event.kind,
    sent,
    suppressed,
    pruned,
    unapproved,
  })
}
