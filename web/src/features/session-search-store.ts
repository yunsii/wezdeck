// Recent searches and 让 agent 找 (docs/session-search.md), outside the
// search sheet: an agent search keeps running while the person types another
// one, closes the sheet, changes page or reloads. The host holds the job and
// its answer; this holds what was searched on this device (localStorage) and
// follows the jobs still running.
import { useSyncExternalStore } from 'react'

import { trace } from '#/lib/client-trace'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import type { AskJob, SearchRecent } from './session-global-search-types'

const KEY = 'wezdeck-session-search-recent'
const CAP = 8
/** the host reuses an answer this long (session_search_ask_store.go) */
const REUSE_MS = 24 * 3600_000
const POLL_MS = 1_000
/** reads that fail in a row before a search counts as lost: a phone coming
 * back or a relay restart fails a few */
const MAX_MISSES = 8

const EMPTY: Array<SearchRecent> = []
let recents: Array<SearchRecent> | undefined
/** rows of answers read on this page (not stored: they go stale) */
const jobs = new Map<string, AskJob>()
const following = new Set<string>()
const listeners = new Set<() => void>()
const settled = new Set<(recent: SearchRecent) => void>()

export const sameQuestion = (a: string, b: string) => norm(a) === norm(b)
const norm = (q: string) => q.trim().split(/\s+/).join(' ').toLowerCase()

function load(): Array<SearchRecent> {
  if (recents) return recents
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    recents = Array.isArray(parsed) ? (parsed as Array<SearchRecent>) : []
  } catch {
    recents = []
  }
  return recents
}

function save(next: Array<SearchRecent>) {
  // a running search is never pushed out by newer ones
  let kept = 0
  recents = next.filter((r) => ++kept <= CAP || r.stage === 'running')
  try {
    localStorage.setItem(KEY, JSON.stringify(recents))
  } catch {
    // blocked storage: this page still has them
  }
  for (const listener of listeners) listener()
}

/** `recent` first, in place of the same search */
function put(recent: SearchRecent) {
  save([
    recent,
    ...load().filter(
      (r) => r.kind !== recent.kind || !sameQuestion(r.q, recent.q),
    ),
  ])
}

const current = (ask: SearchRecent) =>
  load().find((r) => r.kind === 'agent' && r.at === ask.at)

function patch(ask: SearchRecent, change: Partial<SearchRecent>) {
  const found = current(ask)
  if (found)
    save(load().map((r) => (r === found ? { ...found, ...change } : r)))
}

export function useSearchRecents() {
  return useSyncExternalStore(subscribe, load, () => EMPTY)
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const askJobOf = (ask?: SearchRecent) =>
  ask?.job ? jobs.get(ask.job) : undefined

export const askFor = (list: Array<SearchRecent>, q: string) =>
  q.trim()
    ? list.find((r) => r.kind === 'agent' && sameQuestion(r.q, q))
    : undefined

/** a keyword search that led somewhere (a result opened, or Enter) */
export function rememberSearch(q: string) {
  if (q.trim()) put({ kind: 'word', q: q.trim(), at: Date.now() })
}

/** drops the list; searches still running stay */
export function clearRecents() {
  save(load().filter((r) => r.stage === 'running'))
}

export function markAskSeen(ask: SearchRecent) {
  if (ask.stage !== 'running' && !ask.seen) patch(ask, { seen: true })
}

/** told when a search this page follows ends */
export function onAskSettled(listener: (recent: SearchRecent) => void) {
  settled.add(listener)
  return () => void settled.delete(listener)
}

/** Ask, or show the answer this question already has. */
export function askAgent(q: string, fresh = false) {
  q = q.trim()
  if (!q) return
  const prior = askFor(load(), q)
  if (prior?.stage === 'running') return
  if (
    !fresh &&
    prior?.job &&
    prior.stage === 'done' &&
    prior.n &&
    Date.now() - prior.at < REUSE_MS
  ) {
    trace('session-search-ask', { stage: 'reused', age: Date.now() - prior.at })
    readAnswer(prior)
    return
  }
  const ask: SearchRecent = {
    kind: 'agent',
    q,
    at: Date.now(),
    stage: 'running',
  }
  put(ask)
  trace('session-search-ask', { stage: 'start', q_chars: q.length, fresh })
  void hostWrite('session.search.ask', { q, ...(fresh ? { fresh } : {}) })
    .then((reply) => {
      const job = (reply as { job?: string }).job
      if (!job) throw new Error('no job')
      patch(ask, { job })
      return follow({ ...ask, job })
    })
    .catch((cause: unknown) => fail(ask, (cause as Error).message))
}

function fail(ask: SearchRecent, error: string) {
  trace('session-search-ask', {
    stage: 'error',
    ms: Date.now() - ask.at,
    error,
  })
  patch(ask, { stage: 'failed', error, seen: false })
  announce(ask)
}

function announce(ask: SearchRecent) {
  const now = current(ask)
  if (now) for (const listener of settled) listener(now)
}

async function readJob(job: string) {
  const reply = (await hostRead('session.search.ask.job', { job })) as {
    job: AskJob
  }
  jobs.set(job, reply.job)
  return reply.job
}

/** the rows of an answer that ended earlier, as the catalog has them now */
export function readAnswer(ask: SearchRecent) {
  if (!ask.job || ask.stage !== 'done' || following.has(ask.job)) return
  const id = ask.job
  following.add(id)
  readJob(id)
    .then(
      (job) => patch(ask, { n: job.items?.length ?? 0 }),
      // the host dropped it, or is away: Try again asks once more
      (cause: unknown) => {
        if (!jobs.has(id))
          patch(ask, { stage: 'failed', error: (cause as Error).message })
      },
    )
    .finally(() => following.delete(id))
}

async function follow(ask: SearchRecent) {
  const id = ask.job
  if (!id || following.has(id)) return
  following.add(id)
  try {
    let misses = 0
    for (;;) {
      let job: AskJob | undefined
      try {
        job = await readJob(id)
        misses = 0
      } catch (cause) {
        const message = (cause as Error).message
        if (/not found/.test(message) || ++misses >= MAX_MISSES) throw cause
      }
      if (job && job.stage !== 'running') {
        trace('session-search-ask', {
          stage: job.stage,
          ms: Date.now() - ask.at,
          host_ms: job.ms,
          n: job.items?.length ?? 0,
          candidates: job.candidates,
          provider: job.provider,
          error: job.error,
        })
        patch(ask, {
          stage: job.stage,
          // the answer's own age, when the host reused one
          answered: job.created_at,
          n: job.items?.length ?? 0,
          error: job.error,
          seen: false,
        })
        announce(ask)
        return
      }
      if (job) for (const listener of listeners) listener()
      await new Promise((resolve) =>
        setTimeout(resolve, POLL_MS * Math.max(1, misses)),
      )
    }
  } finally {
    following.delete(id)
  }
}

/** After a reload: pick up the searches that were running. */
export function resumeAsks() {
  for (const ask of load()) {
    if (ask.kind !== 'agent' || ask.stage !== 'running') continue
    if (!ask.job) {
      // reloaded before the host answered; one this page just sent is not
      if (ask.at < performance.timeOrigin)
        patch(ask, { stage: 'failed', error: 'interrupted by a reload' })
      continue
    }
    if (following.has(ask.job)) continue
    trace('session-search-ask', { stage: 'resume', ms: Date.now() - ask.at })
    follow(ask).catch((cause: unknown) => fail(ask, (cause as Error).message))
  }
}
