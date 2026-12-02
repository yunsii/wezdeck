import type { z } from 'zod'

import { healthSchema } from './runtime-contract'
import { forcedRemote } from './remote-link'

// The page's loopback entries and which one serves each capability.
const DEFAULT_RUNTIME_URL = 'http://127.0.0.1:35791'
// The POSIX local entry: `wezdeck-host local` in WSL (wezdeck-local.service).
const DEFAULT_LOCAL_URL = 'http://127.0.0.1:35793'

const trimUrl = (url: string) => url.trim().replace(/\/$/, '')

function runtimeCandidates() {
  const configured = import.meta.env.VITE_WEZDECK_RUNTIME_URL?.trim()
  return configured ? [trimUrl(configured)] : [DEFAULT_RUNTIME_URL]
}

function localCandidates() {
  const configured = import.meta.env.VITE_WEZDECK_LOCAL_URL?.trim()
  const runtime = new Set(runtimeCandidates())
  // a build that points both at one address (test stack) has no POSIX entry
  return [configured ? trimUrl(configured) : DEFAULT_LOCAL_URL].filter(
    (url) => !runtime.has(url),
  )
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
type LocalEntries = { posix: LocalEntry | null; runtime: LocalEntry | null }

// Two loopback entries: the POSIX one (WSL, everything that runs in the
// host's sessions) and the Windows Runtime (Windows-only capabilities). Each
// capability goes to the first entry that declares it, POSIX first, so
// dropping a capability from an entry is the rollback.
//
// Cached: a paired remote device would otherwise re-probe loopback (and wait
// for its timeout) before every request.
let lastProbe: { at: number; value: LocalEntries } | undefined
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

async function probeFirst(
  candidates: Array<string>,
): Promise<LocalEntry | null> {
  for (const baseUrl of candidates) {
    const entry = await probeEntry(baseUrl)
    if (entry) return entry
  }
  return null
}

// reads that start together (a snapshot's three) share one probe
let probing: Promise<LocalEntries> | undefined

export async function probeEntriesCached(): Promise<LocalEntries> {
  if (lastProbe && Date.now() - lastProbe.at < 15_000) return lastProbe.value
  probing ??= probeEntries().finally(() => {
    probing = undefined
  })
  return probing
}

async function probeEntries(): Promise<LocalEntries> {
  const [posix, runtime] = await Promise.all([
    probeFirst(localCandidates()),
    probeFirst(runtimeCandidates()),
  ])
  const value = { posix, runtime }
  lastProbe = { at: Date.now(), value }
  const state =
    [posix && 'posix', runtime && 'runtime'].filter(Boolean).join('-') || 'none'
  if (state !== lastRouteState) {
    lastRouteState = state
    void import('./local-events').then(({ recordLocalEvent }) =>
      recordLocalEvent('local-route', { state }),
    )
  }
  return value
}

/** Forget the probe: an entry went away or came back. */
export function invalidateLocalRoutes() {
  lastProbe = undefined
  probing = undefined
}

/**
 * The loopback entries that declare `capability`, POSIX first. `remote`
 * routes (sessions, tickets) honour `?remote=1`, which forces the paired
 * remote link even where loopback works (acceptance on the host itself).
 */
export async function routesFor(
  capability: string,
  remote = true,
): Promise<Array<LocalEntry>> {
  if (remote && forcedRemote()) return []
  const { posix, runtime } = await probeEntriesCached()
  return [posix, runtime].filter((entry): entry is LocalEntry =>
    Boolean(entry?.health.capabilities.includes(capability)),
  )
}

export async function localEntryFor(
  capability: string,
  remote = true,
): Promise<LocalEntry | null> {
  return (await routesFor(capability, remote)).at(0) ?? null
}

export async function anyLocalEntry() {
  if (forcedRemote()) return false
  const { posix, runtime } = await probeEntriesCached()
  return Boolean(posix || runtime)
}

// fetch rejects with TypeError when nothing answered (refused, reset); a
// timeout or an HTTP error means the entry is there and the call itself failed
export const unreachable = (error: unknown) => error instanceof TypeError

/**
 * A read through the first entry for `capability`; when that entry does not
 * answer at all, forget the probe and try the next one. Reads only: a write
 * that may have been delivered is never replayed elsewhere.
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

/** The POSIX entry (`wezdeck-host local`), uncached. */
export async function probePosix() {
  return probeFirst(localCandidates())
}

/** The Windows Runtime (snapshot, /events, Windows-only actions). */
export async function probeRuntime() {
  return probeFirst(runtimeCandidates())
}
