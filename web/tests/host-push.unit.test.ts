// covers: web/src/relay/host-push.ts web/src/lib/push-client.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  dispatchPushEmit,
  handlePushHttp,
  rememberApprovedDevices,
  verifyPushProof,
} from '#/relay/host-push'
import { base64UrlEncode, sendWebPush } from '#/relay/web-push'
import type * as WebPush from '#/relay/web-push'

vi.mock('#/relay/web-push', async (importOriginal) => ({
  ...(await importOriginal<typeof WebPush>()),
  sendWebPush: vi.fn(async () => ({ ok: true, status: 201 })),
}))

// The subset of DurableObjectStorage host-push uses, over a Map.
function fakeStorage() {
  const data = new Map<string, unknown>()
  const storage = {
    data,
    get: async (key: string) => data.get(key),
    put: async (key: string, value: unknown) => void data.set(key, value),
    delete: async (key: string | string[]) => {
      for (const k of Array.isArray(key) ? key : [key]) data.delete(k)
    },
    list: async ({ prefix }: { prefix: string }) =>
      new Map([...data].filter(([k]) => k.startsWith(prefix))),
  }
  return storage as typeof storage & DurableObjectStorage
}

// A browser device key, signed like web/src/lib/push-client.ts pushProof.
async function deviceKey() {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const raw = new Uint8Array(
    (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer,
  )
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
  const id = [...digest.slice(0, 8)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  const proof = async (action: string, endpoint = '', ts = Date.now()) => {
    const message = JSON.stringify({ a: action, d: id, ts, e: endpoint })
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        new TextEncoder().encode(message),
      ),
    )
    return { public_key: base64UrlEncode(raw), ts, sig: base64UrlEncode(sig) }
  }
  return { id, proof }
}

const env = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' }
const endpointFor = (id: string) => `https://push.example/${id}`

async function subscribe(
  storage: DurableObjectStorage,
  device: Awaited<ReturnType<typeof deviceKey>>,
  overrides: Record<string, unknown> = {},
  tag = 'tag-1',
) {
  const endpoint = endpointFor(device.id)
  const body = {
    device_id: device.id,
    subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
    proof: await device.proof('subscribe', endpoint),
    ...overrides,
  }
  return handlePushHttp(
    new Request('https://relay/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
    storage,
    env,
    tag,
  )
}

beforeEach(() => vi.mocked(sendWebPush).mockClear())

describe('push subscriptions need the device key', () => {
  it('accepts a proof from the key the id names', async () => {
    const storage = fakeStorage()
    const res = await subscribe(storage, await deviceKey())
    expect(res.status).toBe(200)
  })

  it('refuses no proof, a stale proof, and another key for the id', async () => {
    const storage = fakeStorage()
    const victim = await deviceKey()
    const attacker = await deviceKey()
    expect(
      (await subscribe(storage, victim, { proof: undefined })).status,
    ).toBe(403)
    const stale = await victim.proof(
      'subscribe',
      endpointFor(victim.id),
      Date.now() - 5 * 60_000,
    )
    expect((await subscribe(storage, victim, { proof: stale })).status).toBe(
      403,
    )
    // the attacker names the victim's id but can only sign with its own key
    const forged = await attacker.proof('subscribe', endpointFor(victim.id))
    expect((await subscribe(storage, victim, { proof: forged })).status).toBe(
      403,
    )
    // a proof for another action or endpoint does not carry over
    const wrongAction = await victim.proof(
      'unsubscribe',
      endpointFor(victim.id),
    )
    expect(
      (await subscribe(storage, victim, { proof: wrongAction })).status,
    ).toBe(403)
    expect(storage.data.size).toBe(1) // only the token tag
  })

  it('verifyPushProof rejects a malformed proof without throwing', async () => {
    expect(await verifyPushProof('subscribe', 'abcd', '', { ts: 1 })).toBe(
      false,
    )
    expect(await verifyPushProof('subscribe', 'abcd', '', 'x')).toBe(false)
  })

  it('caps the number of subscriptions', async () => {
    const storage = fakeStorage()
    for (let i = 0; i < 16; i++) {
      expect((await subscribe(storage, await deviceKey())).status).toBe(200)
    }
    expect((await subscribe(storage, await deviceKey())).status).toBe(429)
  })

  it('drops every subscription when the client token rotates', async () => {
    const storage = fakeStorage()
    await subscribe(storage, await deviceKey(), {}, 'old-tag')
    await subscribe(storage, await deviceKey(), {}, 'new-tag')
    const subs = [...storage.data.keys()].filter((k) =>
      k.startsWith('push_sub:'),
    )
    expect(subs).toHaveLength(1)
  })
})

describe('pushes reach approved devices only', () => {
  it('delivers to the devices the host lists, and remembers the list', async () => {
    const storage = fakeStorage()
    const approved = await deviceKey()
    const revoked = await deviceKey()
    await subscribe(storage, approved)
    await subscribe(storage, revoked)
    const event = { kind: 'session_waiting', title: 't', body: 'b' }
    await dispatchPushEmit(
      { ...event, devices: [approved.id] },
      storage,
      env,
      new Map(),
      'tag-1',
    )
    const targets = vi
      .mocked(sendWebPush)
      .mock.calls.map(([sub]) => (sub as { device_id: string }).device_id)
    expect(targets).toEqual([approved.id])

    // the relay's own host_offline push has no list: it uses the stored one
    vi.mocked(sendWebPush).mockClear()
    await dispatchPushEmit(
      { kind: 'test', title: 'offline' },
      storage,
      env,
      new Map(),
      'tag-1',
    )
    expect(vi.mocked(sendWebPush).mock.calls).toHaveLength(1)
  })

  it('delivers to nobody before the host ever listed devices', async () => {
    const storage = fakeStorage()
    await subscribe(storage, await deviceKey())
    await dispatchPushEmit({ kind: 'test' }, storage, env, new Map(), 'tag-1')
    expect(vi.mocked(sendWebPush)).not.toHaveBeenCalled()
  })

  it('an empty host list clears a stale one', async () => {
    const storage = fakeStorage()
    await rememberApprovedDevices({ devices: ['0123456789abcdef'] }, storage)
    await rememberApprovedDevices({ devices: [] }, storage)
    expect(storage.data.get('push_approved_devices')).toEqual([])
  })
})
