import { beforeEach, describe, expect, it, vi } from 'vitest'

// Capability routing (runtime-client.ts): the page's one loopback entry
// (wezdeck-host local, :35793) for everything on this host — Windows reads and
// actions included, through its desktop adapter — and the paired remote link
// when it does not answer. The Windows Runtime (:35791) is never called.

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

const LOCAL = 'http://127.0.0.1:35793'
const RUNTIME = 'http://127.0.0.1:35791'
const BASE_CAPS = ['remote.read', 'remote.write', 'collab.read', 'clients.read']
const DESKTOP_CAPS = [
  'rime.stats',
  'ime.state',
  'chrome.state',
  'browser.slot',
  'sessions.focus',
  'vscode.focus_or_open',
]

let up: boolean
let calls: Array<string>
let caps: Array<string>

function stubFetch() {
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    const base = url.origin
    calls.push(`${request.method} ${base}${url.pathname}`)
    if (base !== LOCAL || !up) throw new TypeError('fetch failed')
    const json = (body: unknown) => new Response(JSON.stringify(body))
    if (url.pathname === '/api/v1/health')
      return json({
        api_version: 'v1',
        instance_id: 'test',
        ready: true,
        capabilities: caps,
        observed_at: '2026-12-02T00:00:00Z',
      })
    if (url.pathname === '/api/v1/clients')
      return json({ since_ms: 200, clients: [] })
    return json({ via: base, path: url.pathname })
  })
}

async function client() {
  vi.resetModules()
  return import('#/lib/runtime-client')
}

const runtimeCalls = () => calls.filter((c) => c.includes(RUNTIME))

beforeEach(() => {
  up = true
  caps = [...BASE_CAPS, ...DESKTOP_CAPS]
  calls = []
  events.length = 0
  remote.rpc.mockClear()
  remote.write.mockClear()
  stubFetch()
})

describe('local capability routing', () => {
  it('sends session reads and writes to the local entry', async () => {
    const { hostRead, hostWrite } = await client()
    await expect(hostRead('remote.repos' as never)).resolves.toMatchObject({
      via: LOCAL,
    })
    await expect(hostWrite('session.send', {})).resolves.toMatchObject({
      via: LOCAL,
    })
    expect(events).toEqual([['local-route', { state: 'posix' }]])
  })

  it('goes remote when the local entry is down, never to the Runtime', async () => {
    up = false
    const { hostRead } = await client()
    await expect(hostRead('remote.repos' as never)).resolves.toMatchObject({
      via: 'remote',
    })
    expect(events).toEqual([['local-route', { state: 'none' }]])
    expect(runtimeCalls()).toEqual([])
  })

  it('forgets the probe when the local entry stops answering, then goes remote', async () => {
    const { hostRead } = await client()
    await hostRead('remote.repos' as never) // probe: up
    up = false
    await expect(hostRead('remote.repos' as never)).rejects.toThrow()
    await expect(hostRead('remote.repos' as never)).resolves.toMatchObject({
      via: 'remote',
    })
    expect(runtimeCalls()).toEqual([])
  })

  it('never replays a write elsewhere', async () => {
    const { hostWrite } = await client()
    await hostWrite('session.send', {}) // probe: up
    up = false
    await expect(hostWrite('session.send', {})).rejects.toThrow()
    expect(remote.write).not.toHaveBeenCalled()
  })

  it('keeps session.new job polls on the entry that took the write', async () => {
    const { hostRead, hostWrite, invalidateLocalRoutes } = await client()
    await hostWrite('session.new', {})
    invalidateLocalRoutes()
    await hostRead('session.new.job', { job: 'j1' })
    expect(calls.at(-1)).toBe(`GET ${LOCAL}/api/v1/remote/session.new.job`)
  })

  it('keeps job polls on the remote link when the write went there', async () => {
    up = false
    const { hostRead, hostWrite, invalidateLocalRoutes } = await client()
    await hostWrite('session.new', {})
    up = true
    invalidateLocalRoutes()
    await hostRead('session.new.job', { job: 'j1' })
    expect(remote.rpc).toHaveBeenCalledWith('session.new.job', { job: 'j1' })
  })

  it('reads desktop state through the local entry', async () => {
    const { getRuntimeSnapshot, getBrowserSlot } = await client()
    await expect(getRuntimeSnapshot()).resolves.toMatchObject({
      baseUrl: LOCAL,
    })
    await getBrowserSlot()
    for (const path of ['rime/stats', 'ime', 'chrome', 'browser'])
      expect(calls).toContain(`GET ${LOCAL}/api/v1/${path}`)
    expect(runtimeCalls()).toEqual([])
  })

  it('leaves desktop state empty when the entry has no adapter', async () => {
    caps = BASE_CAPS
    const { getRuntimeSnapshot } = await client()
    await expect(getRuntimeSnapshot()).resolves.toMatchObject({
      rime: null,
      ime: null,
    })
    expect(runtimeCalls()).toEqual([])
  })

  it('fails the snapshot when the local entry does not answer', async () => {
    up = false
    const { getRuntimeSnapshot } = await client()
    await expect(getRuntimeSnapshot()).rejects.toThrow(/not reachable/)
    expect(runtimeCalls()).toEqual([])
  })

  it('sends Windows actions through the local entry', async () => {
    const { postRuntimeAction } = await client()
    // the stub's body is not an action result; only the route matters here
    await postRuntimeAction('vscode', 'focus_or_open', { path: '/x' }).catch(
      () => null,
    )
    await postRuntimeAction('sessions', 'focus_window', {}).catch(() => null)
    expect(calls).toContain(`POST ${LOCAL}/api/v1/actions/vscode/focus_or_open`)
    expect(calls).toContain(
      `POST ${LOCAL}/api/v1/actions/sessions/focus_window`,
    )
    expect(runtimeCalls()).toEqual([])
  })

  it('refuses a Windows action the entry does not declare', async () => {
    caps = BASE_CAPS
    const { postRuntimeAction } = await client()
    await expect(postRuntimeAction('sessions', 'focus', {})).rejects.toThrow(
      /desktop adapter/,
    )
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual([])
  })

  it('reads the client table from the local entry', async () => {
    const { readLocalClients } = await client()
    await expect(readLocalClients()).resolves.toMatchObject({ since_ms: 200 })
    expect(calls).toContain(`GET ${LOCAL}/api/v1/clients`)
  })
})
