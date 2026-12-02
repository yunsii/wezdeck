import type { z } from 'zod'

import { healthSchema } from './runtime-contract'
import { forcedRemote } from './remote-link'

// The page's one loopback entry: `wezdeck-host local` (wezdeck-local.service).
// It serves everything on this host and forwards what only the GUI host's OS
// can do to its desktop adapter — on Windows, the Windows Runtime, which the
// page never calls itself (docs/architecture.md "Posix Host").
const DEFAULT_LOCAL_URL = 'http://127.0.0.1:35793'

const trimUrl = (url: string) => url.trim().replace(/\/$/, '')

function localUrl() {
  const configured = import.meta.env.VITE_WEZDECK_LOCAL_URL?.trim()
  return configured ? trimUrl(configured) : DEFAULT_LOCAL_URL
}

export function withLoopbackAddress(url: string, init: RequestInit = {}) {
  return new Request(url, {
    ...init,
    targetAddressSpace: 'loopback',
  } as RequestInit & { targetAddressSpace: 'loopback' })
}

export async function requestJson<T>(
  baseUrl: string,
  path: string,
  parse: (value: unknown) => T,
  init: RequestInit = {},
  timeoutMs = 900,
) {
  const response = await fetch(
    withLoopbackAddress(`${baseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', ...init.headers },
    }),
  )
  if (!response.ok) throw new Error(`runtime returned HTTP ${response.status}`)
  return parse(await response.json())
}

export type LocalEntry = {
  baseUrl: string
  health: z.infer<typeof healthSchema>
}
// Cached: a paired remote device would otherwise re-probe loopback (and wait
// for its timeout) before every request.
let lastProbe: { at: number; value: LocalEntry | null } | undefined
let lastRouteState = ''

async function probeEntry(baseUrl: string): Promise<LocalEntry | null> {
  try {
    const health = await requestJson(
      baseUrl,
      '/api/v1/health',
      healthSchema.parse,
    )
    return { baseUrl, health }
  } catch {
    return null
  }
}

// reads that start together (a snapshot's three) share one probe
let probing: Promise<LocalEntry | null> | undefined

export async function probeLocalCached(): Promise<LocalEntry | null> {
  if (lastProbe && Date.now() - lastProbe.at < 15_000) return lastProbe.value
  probing ??= probeLocalEntry().finally(() => {
    probing = undefined
  })
  return probing
}

async function probeLocalEntry(): Promise<LocalEntry | null> {
  const value = await probeEntry(localUrl())
  lastProbe = { at: Date.now(), value }
  const state = value ? 'posix' : 'none'
  if (state !== lastRouteState) {
    lastRouteState = state
    void import('./local-events').then(({ recordLocalEvent }) =>
      recordLocalEvent('local-route', { state }),
    )
  }
  return value
}

/** Forget the probe: the entry went away or came back. */
export function invalidateLocalRoutes() {
  lastProbe = undefined
  probing = undefined
}

/**
 * The loopback entry when it declares `capability` (a list: empty or one).
 * `remote` routes (sessions, tickets) honour `?remote=1`, which forces the
 * paired remote link even where loopback works (acceptance on the host).
 */
export async function routesFor(
  capability: string,
  remote = true,
): Promise<Array<LocalEntry>> {
  if (remote && forcedRemote()) return []
  const entry = await probeLocalCached()
  return entry?.health.capabilities.includes(capability) ? [entry] : []
}

export async function localEntryFor(
  capability: string,
  remote = true,
): Promise<LocalEntry | null> {
  return (await routesFor(capability, remote)).at(0) ?? null
}

export async function anyLocalEntry() {
  if (forcedRemote()) return false
  return Boolean(await probeLocalCached())
}

// fetch rejects with TypeError when nothing answered (refused, reset); a
// timeout or an HTTP error means the entry is there and the call itself failed
export const unreachable = (error: unknown) => error instanceof TypeError

/**
 * A read through the entry for `capability`; when it does not answer at all,
 * forget the probe so the next call finds out again (and goes remote). Reads
 * only: a write that may have been delivered is never replayed.
 */
export async function readVia<T, TEntry extends { baseUrl: string }>(
  routes: Array<TEntry>,
  read: (entry: TEntry) => Promise<T>,
): Promise<T> {
  let failure: unknown
  for (const entry of routes) {
    try {
      return await read(entry)
    } catch (error) {
      if (!unreachable(error)) throw error
      invalidateLocalRoutes()
      failure = error
    }
  }
  throw failure ?? new Error('no local entry')
}

export async function readsLocally() {
  return (await routesFor('remote.read')).length > 0
}

/** The local entry (`wezdeck-host local`), uncached. */
export async function probePosix() {
  return probeEntry(localUrl())
}
