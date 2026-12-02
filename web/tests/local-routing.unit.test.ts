import { beforeEach, describe, expect, it, vi } from 'vitest'

// Capability routing between the two loopback entries (runtime-client.ts):
// POSIX (wezdeck-host local, :35793) first, the Windows Runtime (:35791) for
// what only it declares, the paired remote link when neither answers.

const remote = vi.hoisted(() => ({
  rpc: vi.fn(async (action: string) => ({ via: 'remote', action })),
  write: vi.fn(async (action: string) => ({ via: 'remote', action })),
}))
const events = vi.hoisted(() => [] as Array<[string, unknown]>)

vi.mock('#/lib/remote-link', () => ({
  forcedRemote: () => false,
  remoteLink: { ...remote, start: () => {}, token: () => 'token' },
}))
vi.mock('#/lib/local-events', () => ({
  recordLocalEvent: (kind: string, data: unknown) => events.push([kind, data]),
}))

const POSIX = 'http://127.0.0.1:35793'
const RUNTIME = 'http://127.0.0.1:35791'
const POSIX_CAPS = [
  'remote.read',
  'remote.write',
  'collab.read',
  'clients.read',
]
const RUNTIME_CAPS = [
  ...POSIX_CAPS,
  'rime.stats',
  'ime.state',
  'chrome.state',
  'browser.slot',
]

const DESKTOP_CAPS = ['rime.stats', 'ime.state', 'chrome.state', 'browser.slot']

let up: Record<string, boolean>
let calls: Array<string>
let posixCaps: Array<string>

function health(caps: Array<string>) {
  return {
    api_version: 'v1',
    instance_id: 'test',
    ready: true,
    capabilities: caps,
    observed_at: '2026-12-02T00:00:00Z',
  }
}

function stubFetch() {
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    const base = url.origin
    if (!up[base]) throw new TypeError('fetch failed')
    calls.push(`${request.method} ${base}${url.pathname}`)
    const json = (body: unknown) => new Response(JSON.stringify(body))
    if (url.pathname === '/api/v1/health')
      return json(health(base === POSIX ? posixCaps : RUNTIME_CAPS))
    if (url.pathname === '/api/v1/clients')
      return json({
        since_ms: base === POSIX ? 200 : 100,
        clients: [
          {
            origin: 'https://wezdeck.yuns.love',
            user_agent: 'ua',
            first_seen: base === POSIX ? '2026-12-02T02' : '2026-12-02T01',
            last_seen: base === POSIX ? '2026-12-02T09' : '2026-12-02T08',
            requests: base === POSIX ? 5 : 3,
            writes: 1,
            live: base === POSIX ? 0 : 1,
          },
        ],
      })
    return json({ via: base, path: url.pathname })
  })
}

async function client() {
  vi.resetModules()
  return import('#/lib/runtime-client')
}

beforeEach(() => {
  up = { [POSIX]: true, [RUNTIME]: true }
  posixCaps = POSIX_CAPS
  calls = []
  events.length = 0
  remote.rpc.mockClear()
  remote.write.mockClear()
  stubFetch()
})

describe('local capability routing', () => {
  it('sends session reads and writes to the POSIX entry first', async () => {
    const { hostRead, hostWrite } = await client()
    await expect(hostRead('remote.repos' as never)).resolves.toMatchObject({
      via: POSIX,
    })
    await expect(hostWrite('session.send', {})).resolves.toMatchObject({
      via: POSIX,
    })
    expect(events).toEqual([['local-route', { state: 'posix-runtime' }]])
  })

  it('falls back to the Runtime when the POSIX entry is down', async () => {
    up[POSIX] = false
    const { hostRead, getCollab } = await client()
    await expect(hostRead('remote.repos' as never)).resolves.toMatchObject({
      via: RUNTIME,
    })
    expect(await getCollab('health')).toBeDefined()
    expect(calls).toContain(`GET ${RUNTIME}/api/v1/collab/health`)
    expect(events).toEqual([['local-route', { state: 'runtime' }]])
  })

  it('retries a read on the next entry when the first stops answering', async () => {
    const { hostRead } = await client()
    await hostRead('remote.repos' as never) // probe: both up
    up[POSIX] = false
    await expect(hostRead('remote.repos' as never)).resolves.toMatchObject({
      via: RUNTIME,
    })
  })

  it('never replays a write on another entry', async () => {
    const { hostWrite } = await client()
    await hostWrite('session.send', {}) // probe: both up
    up[POSIX] = false
    await expect(hostWrite('session.send', {})).rejects.toThrow()
    expect(calls.filter((c) => c.startsWith(`POST ${RUNTIME}`))).toEqual([])
  })

  it('keeps session.new job polls on the entry that took the write', async () => {
    const { hostRead, hostWrite, invalidateLocalRoutes } = await client()
    await hostWrite('session.new', {})
    invalidateLocalRoutes()
    up[RUNTIME] = true
    await hostRead('session.new.job', { job: 'j1' })
    expect(calls.at(-1)).toBe(`GET ${POSIX}/api/v1/remote/session.new.job`)
  })

  it('keeps job polls on the remote link when the write went there', async () => {
    up[POSIX] = false
    up[RUNTIME] = false
    const { hostRead, hostWrite, invalidateLocalRoutes } = await client()
    await hostWrite('session.new', {})
    up[POSIX] = true
    invalidateLocalRoutes()
    await hostRead('session.new.job', { job: 'j1' })
    expect(remote.rpc).toHaveBeenCalledWith('session.new.job', { job: 'j1' })
  })

  it('reads desktop state through the POSIX entry when it declares it', async () => {
    posixCaps = [...POSIX_CAPS, ...DESKTOP_CAPS]
    const { getRuntimeSnapshot, getBrowserSlot } = await client()
    await getRuntimeSnapshot()
    await getBrowserSlot()
    for (const path of ['rime/stats', 'ime', 'chrome', 'browser'])
      expect(calls).toContain(`GET ${POSIX}/api/v1/${path}`)
    expect(
      calls.filter(
        (c) => c.startsWith(`GET ${RUNTIME}/api/v1/`) && !c.endsWith('/health'),
      ),
    ).toEqual([])
  })

  it('reads desktop state from the Runtime when the POSIX entry has no adapter', async () => {
    const { getRuntimeSnapshot, getBrowserSlot } = await client()
    await getRuntimeSnapshot()
    await getBrowserSlot()
    for (const path of ['rime/stats', 'ime', 'chrome', 'browser'])
      expect(calls).toContain(`GET ${RUNTIME}/api/v1/${path}`)
  })

  it('takes the page health from the POSIX entry, the Runtime only when it is down', async () => {
    posixCaps = [...POSIX_CAPS, ...DESKTOP_CAPS]
    const { getRuntimeSnapshot } = await client()
    await expect(getRuntimeSnapshot()).resolves.toMatchObject({
      entry: 'posix',
      baseUrl: POSIX,
    })
    // the Runtime is only probed once, to keep it as the fallback route
    expect(calls.filter((c) => c.startsWith(`GET ${RUNTIME}`))).toEqual([
      `GET ${RUNTIME}/api/v1/health`,
    ])
    up[POSIX] = false
    const again = await client()
    await expect(again.getRuntimeSnapshot()).resolves.toMatchObject({
      entry: 'runtime',
      baseUrl: RUNTIME,
    })
  })

  it('sends Windows actions through the POSIX entry when it declares them', async () => {
    posixCaps = [
      ...POSIX_CAPS,
      ...DESKTOP_CAPS,
      'sessions.focus',
      'vscode.focus_or_open',
    ]
    const { postRuntimeAction } = await client()
    await postRuntimeAction('vscode', 'focus_or_open', { path: '/x' }).catch(
      () => null,
    )
    await postRuntimeAction('sessions', 'focus_window', {}).catch(() => null)
    expect(calls).toContain(`POST ${POSIX}/api/v1/actions/vscode/focus_or_open`)
    expect(calls).toContain(
      `POST ${POSIX}/api/v1/actions/sessions/focus_window`,
    )
    expect(calls.filter((c) => c.startsWith(`POST ${RUNTIME}`))).toEqual([])
  })

  it('sends Windows actions to the Runtime when the POSIX entry has no adapter', async () => {
    const { postRuntimeAction } = await client()
    await postRuntimeAction('sessions', 'focus', {}).catch(() => null)
    expect(calls).toContain(`POST ${RUNTIME}/api/v1/actions/sessions/focus`)
  })

  it('merges the client tables of both entries', async () => {
    const { readLocalClients } = await client()
    const merged = await readLocalClients()
    expect(merged.since_ms).toBe(100)
    expect(merged.clients).toEqual([
      expect.objectContaining({
        first_seen: '2026-12-02T01',
        last_seen: '2026-12-02T09',
        requests: 8,
        writes: 2,
        live: 1,
      }),
    ])
  })
})
