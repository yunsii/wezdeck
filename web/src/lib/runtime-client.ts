import type { z } from 'zod'

import {
  collabEventsSchema,
  collabGraphSchema,
  collabHealthSchema,
  collabListSchema,
  collabMetricsSchema,
  collabPromptSchema,
  collabRunSchema,
  collabShowSchema,
  collabTranscriptSchema,
  chromeStateSchema,
  diagnosticsStateSchema,
  imeStateSchema,
  rimeStatsSchema,
  runtimeActionResponseSchema,
  wslBridgeStatusSchema,
} from './runtime-contract'
import {
  anyLocalEntry,
  invalidateLocalRoutes,
  localEntryFor,
  probeEntriesCached,
  probePosix,
  probeRuntime,
  readVia,
  requestJson,
  routesFor,
  unreachable,
} from './local-routes'
import { remoteLink } from './remote-link'
import type { HostReadAction } from './host-read-actions'
import type {
  RuntimeActionResponse,
  DiagnosticsState,
  RuntimeSnapshot,
  WslBridgeStatus,
} from './runtime-contract'
import { mapSessionIds } from './session-ids'

export {
  invalidateLocalRoutes,
  localEntryFor,
  probePosix,
  probeRuntime,
  readsLocally,
} from './local-routes'
export type { LocalEntry } from './local-routes'

async function requireRuntime() {
  const connection = await probeRuntime()
  if (!connection) throw new Error('WezDeck Runtime is not reachable')
  return connection
}

// A new-session write and its job polls must stay on one transport: jobs live
// in the memory of the process that took the write (the POSIX entry, the
// Runtime's bridge, or the relay), and asking another one reports an unknown
// job forever.
let sessionNewVia: string | undefined
let sessionOpenVia: string | undefined
const VIA_REMOTE = 'remote'

export async function getRuntimeSnapshot(): Promise<RuntimeSnapshot> {
  // the POSIX entry is the page's host; the Runtime only stands in when it is down
  const posix = await probePosix()
  const { baseUrl, health } = posix ?? (await requireRuntime())
  // desktop reads go by capability: the POSIX entry forwards them to its
  // platform adapter (internal/localhttp/desktop.go), else the Runtime
  const [rime, ime, chrome] = await Promise.all([
    desktopRead('rime.stats', '/api/v1/rime/stats', rimeStatsSchema.parse),
    desktopRead('ime.state', '/api/v1/ime', imeStateSchema.parse),
    desktopRead('chrome.state', '/api/v1/chrome', chromeStateSchema.parse),
  ])
  return {
    entry: posix ? 'posix' : 'runtime',
    baseUrl,
    health,
    rime,
    ime,
    chrome,
  }
}

async function desktopRead<T>(
  capability: string,
  path: string,
  parse: (value: unknown) => T,
): Promise<T | null> {
  return readVia(await routesFor(capability, false), (entry) =>
    requestJson(entry.baseUrl, path, parse),
  ).catch(() => null)
}

export async function getWslBridgeStatus(): Promise<WslBridgeStatus> {
  const fallback = { available: false, socket: '' }
  const entry = await requireLocalEntry('wsl.status')
  if (!entry) return fallback
  return readOptional(
    entry.baseUrl,
    '/api/v1/wsl',
    wslBridgeStatusSchema.parse,
    fallback,
    3_000,
  )
}

export type BrowserSlot = {
  /** which backend holds the browser slot (apply-browser-backend) */
  backend: 'ego' | 'cdp' | null
  ego_alive?: boolean
  ego_updated_at_ms?: number
}

/** the browser slot, from the status file the Runtime reads (/api/v1/browser) */
export async function getBrowserSlot(): Promise<BrowserSlot> {
  const fallback: BrowserSlot = { backend: null }
  const entry = await requireLocalEntry('browser.slot')
  if (!entry) return fallback
  return readOptional(
    entry.baseUrl,
    '/api/v1/browser',
    (value) => value as BrowserSlot,
    fallback,
  )
}

/**
 * The entry for a host-only read (no remote equivalent): null when no entry
 * declares it, an error when neither entry answers at all.
 */
async function requireLocalEntry(capability: string) {
  const entry = await localEntryFor(capability, false)
  if (entry) return entry
  const { posix, runtime } = await probeEntriesCached()
  if (!posix && !runtime) throw new Error('WezDeck Runtime is not reachable')
  return null
}

async function readOptional<T>(
  baseUrl: string,
  path: string,
  parse: (value: unknown) => T,
  fallback: T,
  timeoutMs = 900,
) {
  try {
    return await requestJson(baseUrl, path, parse, {}, timeoutMs)
  } catch {
    return fallback
  }
}

export async function getDiagnostics(
  options: {
    limit?: number
    category?: string
    level?: string
    source?: string
    trace?: string
    query?: string
  } = {},
): Promise<DiagnosticsState> {
  const routes = await routesFor('diagnostics.logs', false)
  if (!routes.length) routes.push(await requireRuntime())
  const params = new URLSearchParams()
  if (options.limit) params.set('limit', String(options.limit))
  if (options.category) params.set('category', options.category)
  if (options.level) params.set('level', options.level)
  if (options.source) params.set('source', options.source)
  if (options.trace) params.set('trace', options.trace)
  if (options.query) params.set('q', options.query)
  const suffix = params.toString()
  return readVia(routes, (entry) =>
    requestJson(
      entry.baseUrl,
      `/api/v1/diagnostics${suffix ? `?${suffix}` : ''}`,
      diagnosticsStateSchema.parse,
      {},
      3_000,
    ),
  )
}

// the Windows actions the page may call, by the capability that declares them
const actionCapability: Record<string, string | undefined> = {
  'sessions/focus': 'sessions.focus',
  'sessions/focus_window': 'sessions.focus',
  'vscode/focus_or_open': 'vscode.focus_or_open',
}

export async function postRuntimeAction(
  domain: string,
  action: string,
  payload: Record<string, unknown>,
  timeoutMs?: number,
): Promise<RuntimeActionResponse> {
  // the POSIX entry forwards it to its desktop adapter; a write is never
  // replayed on the other entry
  const capability = actionCapability[`${domain}/${action}`]
  const entry =
    (capability ? await localEntryFor(capability, false) : null) ??
    (await requireRuntime())
  return requestJson(
    entry.baseUrl,
    `/api/v1/actions/${encodeURIComponent(domain)}/${encodeURIComponent(action)}`,
    runtimeActionResponseSchema.parse,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
    timeoutMs,
  )
}

export function runtimeEventsUrl(baseUrl: string) {
  const url = new URL('/events', baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

// ---------------------------------------------------------------- collab
// `ticket api` through Runtime GET /api/v1/collab/<command>. A missing
// capability, HTTP error, or schema mismatch degrades to {ok:false} so the
// page renders "unavailable" instead of an error screen.
export type CollabCommand =
  | 'health'
  | 'list'
  | 'show'
  | 'events'
  | 'run'
  | 'prompt'
  | 'transcript'
  | 'metrics'
  | 'graph'

const collabParsers = {
  health: collabHealthSchema,
  list: collabListSchema,
  show: collabShowSchema,
  events: collabEventsSchema,
  run: collabRunSchema,
  prompt: collabPromptSchema,
  transcript: collabTranscriptSchema,
  metrics: collabMetricsSchema,
  graph: collabGraphSchema,
} as const

type CollabResult<TCommand extends CollabCommand> = z.infer<
  (typeof collabParsers)[TCommand]
>

export async function getCollab<TCommand extends CollabCommand>(
  command: TCommand,
  params: Record<string, string | number | undefined> = {},
): Promise<CollabResult<TCommand>> {
  const schema = collabParsers[command]
  const unavailable = (message: string) =>
    schema.parse({
      v: 1,
      ok: false,
      error: { code: 'unavailable', message },
    }) as CollabResult<TCommand>
  if (!(await anyLocalEntry())) {
    // No loopback entry (phone / tablet): go through the paired remote
    // link (WebRTC DataChannel, else the Cloudflare relay socket).
    remoteLink.start()
    if (!remoteLink.token()) {
      return unavailable('WezDeck Runtime is not reachable')
    }
    try {
      const args = Object.fromEntries(
        Object.entries(params).filter(([, v]) => v !== undefined && v !== ''),
      )
      return schema.parse(
        await remoteLink.rpc(command, args),
      ) as CollabResult<TCommand>
    } catch (error) {
      return unavailable(error instanceof Error ? error.message : String(error))
    }
  }
  const routes = await routesFor('collab.read')
  if (!routes.length) {
    return unavailable('Runtime does not expose collab.read yet')
  }
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value))
  }
  const suffix = query.toString()
  try {
    return (await readVia(routes, (entry) =>
      requestJson(
        entry.baseUrl,
        `/api/v1/collab/${command}${suffix ? `?${suffix}` : ''}`,
        (value) => schema.parse(value),
        {},
        6_000,
      ),
    )) as CollabResult<TCommand>
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Session reads, the same way collab reads go: a browser on the host asks
 * a loopback entry (GET /api/v1/remote/<action>, the same readRPC the relay
 * runs), so it sees sessions without pairing; other devices go over the
 * paired remote link.
 */
export async function hostRead(
  action: HostReadAction,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  return mapSessionIds(action, args, await hostReadRaw(action, args))
}

async function hostReadRaw(
  action: HostReadAction,
  args: Record<string, unknown>,
): Promise<unknown> {
  const pinned =
    action === 'session.new.job'
      ? sessionNewVia
      : action === 'session.open.job'
        ? sessionOpenVia
        : undefined
  if (pinned === VIA_REMOTE) return remoteLink.rpc(action, args)
  const routes = pinned ? [{ baseUrl: pinned }] : await routesFor('remote.read')
  if (!routes.length) return remoteLink.rpc(action, args)
  const result = await readVia(routes, (entry) =>
    requestJson(
      entry.baseUrl,
      `/api/v1/remote/${action}?args=${encodeURIComponent(JSON.stringify(args))}`,
      (value) => value,
      {},
      9_000,
    ),
  )
  if (
    result &&
    typeof result === 'object' &&
    (result as { available?: unknown }).available === false
  ) {
    const error = (result as { error?: unknown }).error
    throw new Error(String(error ?? 'the host bridge is unavailable'))
  }
  return result
}

export async function hasLocalWrite() {
  return (await routesFor('remote.write')).length > 0
}

/** Best-effort, bounded diagnostics from a page using the loopback Runtime. */
export async function postLocalEvents(events: Array<unknown>, dropped: number) {
  const local = await localEntryFor('web.events')
  if (!local) return false
  await requestJson(
    local.baseUrl,
    '/api/v1/web-events',
    (value) => value,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events, dropped }),
    },
    3_000,
  )
  return true
}

/**
 * Writes into sessions and tickets. On this computer, through a loopback
 * entry (POST /api/v1/remote/<action>): loopback, origin-checked, no device
 * key to pair and approve. Elsewhere, over the remote link, signed by this
 * device's approved key. The host runs the same action and guards either way.
 */
export async function hostWrite(
  action: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  args = {
    ...args,
    client_op:
      typeof args.client_op === 'string' ? args.client_op : crypto.randomUUID(),
  }
  // the trust answer goes where the session.new it answers went
  const pinned = action === 'session.new.trust' ? sessionNewVia : undefined
  if (pinned === VIA_REMOTE) return remoteLink.write(action, args)
  const local = pinned
    ? { baseUrl: pinned }
    : await localEntryFor('remote.write')
  const via = local?.baseUrl ?? VIA_REMOTE
  if (action === 'session.new' || action === 'session.new.trust') {
    sessionNewVia = via
  }
  if (action === 'session.open') sessionOpenVia = via
  if (!local) return remoteLink.write(action, args)
  let result: unknown
  try {
    result = await requestJson(
      local.baseUrl,
      `/api/v1/remote/${action}`,
      (value) => value,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(args),
      },
      80_000,
    )
  } catch (error) {
    let receipt: { status?: string; result?: unknown; error?: string }
    try {
      receipt = await requestJson(
        local.baseUrl,
        `/api/v1/remote/write.status?args=${encodeURIComponent(JSON.stringify({ client_op: args.client_op }))}`,
        (value) => value as typeof receipt,
        {},
        9_000,
      )
    } catch {
      if (unreachable(error)) invalidateLocalRoutes()
      throw error
    }
    if (receipt.status === 'done') {
      if (receipt.error) throw new Error(receipt.error)
      return receipt.result
    }
    if (receipt.status === 'started')
      throw new Error(`write result pending: ${args.client_op}`)
    throw error
  }
  if (
    result &&
    typeof result === 'object' &&
    (result as { available?: unknown }).available === false
  ) {
    const error = (result as { error?: unknown }).error
    throw new Error(String(error ?? 'the host bridge is unavailable'))
  }
  return result
}

export type LocalClient = {
  origin: string
  user_agent: string
  first_seen: string
  last_seen: string
  requests: number
  writes: number
  /** open /events sockets: a tab that is open right now */
  live: number
}

type LocalClients = { since_ms: number; clients: Array<LocalClient> }

/**
 * Every source on the host that used a loopback entry (Origin + browser),
 * kept in each entry's memory since it started (RuntimeWebServer.Clients.cs,
 * localhttp/clients.go), merged: a tab talks to both. Local only: there is
 * no relay equivalent.
 */
export async function readLocalClients(): Promise<LocalClients> {
  const routes = await routesFor('clients.read', false)
  if (!routes.length)
    throw new Error('the local Runtime does not list clients yet (sync it)')
  const lists = await Promise.all(
    routes.map((entry) =>
      requestJson(
        entry.baseUrl,
        '/api/v1/clients',
        (value) => value as LocalClients,
        {},
        5_000,
      ).catch(() => null),
    ),
  )
  return mergeLocalClients(lists.filter((list) => list !== null))
}

export function mergeLocalClients(lists: Array<LocalClients>): LocalClients {
  if (!lists.length) throw new Error('no loopback entry listed its clients')
  const merged = new Map<string, LocalClient>()
  for (const list of lists) {
    for (const client of list.clients) {
      const key = `${client.origin}\n${client.user_agent}`
      const seen = merged.get(key)
      merged.set(
        key,
        seen
          ? {
              ...seen,
              first_seen:
                seen.first_seen < client.first_seen
                  ? seen.first_seen
                  : client.first_seen,
              last_seen:
                seen.last_seen > client.last_seen
                  ? seen.last_seen
                  : client.last_seen,
              requests: seen.requests + client.requests,
              writes: seen.writes + client.writes,
              live: seen.live + client.live,
            }
          : client,
      )
    }
  }
  return {
    since_ms: Math.min(...lists.map((list) => list.since_ms)),
    clients: [...merged.values()].sort((a, b) =>
      b.last_seen.localeCompare(a.last_seen),
    ),
  }
}
