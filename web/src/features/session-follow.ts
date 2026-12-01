// Follow a pane's current session when the host says this URL was replaced
// (/new, /clear, /resume, handoff). Two channels: detail `replaced_by` (fast
// poll) and sessions `redirects` (list poll — works even if the detail never
// mounted). Same toast, deduped so both channels do not fire twice.
//
// Cycle guard: once this page has left a session id by following, never
// auto-navigate back to it. Mutual cleared_to / replaced_by (A→B and B→A)
// used to bounce the URL forever; toast dedupe alone still called navigate.
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect } from 'react'
import { toast } from 'sonner'

import { trace } from '#/lib/client-trace'
import { useLocale } from '#/lib/locale-context'

import { prefetchSession, useSessions } from './console-sessions'
import { detailKey } from './session-detail-read'
import { transferPending } from './session-send'

const toasted = new Set<string>()
const locallyStartedNew = new Map<string, number>()
/** Session ids this page already left via an auto-follow (cycle break). */
const leftViaFollow = new Set<string>()
const warming = new Map<string, Promise<void>>()

function followKey(from: string, to: string) {
  return `${from}>${to}`
}

/**
 * Whether the page should auto-navigate `from` → `to`. Refuses a hop onto a
 * session this page already left by following — that closes A↔B (and longer)
 * redirect cycles without blocking a later handoff out of a fresh id.
 */
export function canFollowSession(
  from: string,
  to: string,
  left: ReadonlySet<string> = leftViaFollow,
): boolean {
  if (!from || !to || from === to) return false
  if (left.has(to)) return false
  return true
}

/** Test helper: clear module follow state between cases. */
export function resetSessionFollowState() {
  toasted.clear()
  locallyStartedNew.clear()
  leftViaFollow.clear()
  warming.clear()
}

export function markLocallyStartedNewConversation(id: string) {
  locallyStartedNew.set(id, Date.now())
}

/**
 * This page just started the session's next chat (/new, fresh restart): its
 * old chat is gone before the new one is listed. Peek, unlike consume.
 */
export function startedNewConversationRecently(id: string, within = 30_000) {
  const started = locallyStartedNew.get(id)
  return started !== undefined && Date.now() - started < within
}

export function clearLocallyStartedNewConversation(id: string) {
  locallyStartedNew.delete(id)
}

export function consumeLocallyStartedNewConversation(id: string) {
  const started = locallyStartedNew.get(id)
  locallyStartedNew.delete(id)
  return started !== undefined && Date.now() - started < 120_000
}

export function isPendingResolution(from: string, to: string) {
  return from.startsWith('pending-') && !to.startsWith('pending-')
}

export function sessionIdFromPath(path: string) {
  return /\/console\/sessions\/([^/]+)\/?$/.exec(path)?.[1]
}

export type FollowSource = 'replaced_by' | 'list-redirect' | 'write'

/**
 * Defense-in-depth guard for list-driven redirects: never redirect away from a
 * session that is still live in the list, and never redirect to an unlisted id.
 */
export function isConsistentListRedirect(
  from: string,
  to: string,
  listedIds: ReadonlySet<string>,
): boolean {
  if (!from || !to || from === to) return false
  if (listedIds.has(from)) return false
  if (!listedIds.has(to)) return false
  return true
}

export function useNavigateToSession() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const router = useRouter()
  const client = useQueryClient()
  const { locale } = useLocale()
  return useCallback(
    (from: string, to: string, source: FollowSource = 'write') => {
      if (sessionIdFromPath(router.state.location.pathname) !== from)
        return Promise.resolve()
      if (!canFollowSession(from, to)) {
        trace('session-follow', {
          id: to,
          action: from,
          source,
          skipped: 'cycle',
        })
        return Promise.resolve()
      }
      const key = followKey(from, to)
      const ongoing = warming.get(key)
      if (ongoing) return ongoing
      const started = performance.now()
      const follow = async () => {
        try {
          for (let attempt = 0; attempt < 12; attempt++) {
            await prefetchSession(client, to)
            if (client.getQueryData<{ id?: string }>(detailKey(to))?.id === to)
              break
            if (attempt < 11)
              await new Promise((resolve) => setTimeout(resolve, 250))
          }
          if (client.getQueryData<{ id?: string }>(detailKey(to))?.id !== to) {
            trace('session-follow', {
              id: to,
              action: from,
              source,
              skipped: 'target-unavailable',
            })
            return
          }
          if (sessionIdFromPath(router.state.location.pathname) !== from) {
            trace('session-follow', {
              id: to,
              action: from,
              source,
              skipped: 'route-changed',
            })
            return
          }
          if (!canFollowSession(from, to)) return
          leftViaFollow.add(from)
          const resolvingPending = isPendingResolution(from, to)
          if (resolvingPending) transferPending(from, to)
          const first = !toasted.has(key)
          const locallyStarted = consumeLocallyStartedNewConversation(from)
          if (
            first &&
            !resolvingPending &&
            source !== 'write' &&
            !locallyStarted
          ) {
            toasted.add(key)
            toast(t`This pane switched sessions`)
          }
          trace('session-follow', {
            id: to,
            action: from,
            source,
            warm_ms: Math.round(performance.now() - started),
          })
          await navigate({
            to: '/{-$locale}/console/sessions/$id',
            params: { locale: locale === 'en' ? undefined : locale, id: to },
            replace: true,
          })
        } catch {
          trace('session-follow', {
            id: to,
            action: from,
            source,
            skipped: 'warm-failed',
          })
        } finally {
          warming.delete(key)
        }
      }
      const task = follow()
      warming.set(key, task)
      return task
    },
    [navigate, router, client, locale, t],
  )
}

/**
 * Detail poll: host answers the old id with replaced_by. Follow in place.
 */
export function useFollowReplacement(replacedBy?: string) {
  const id = useRouterState({
    select: (s) =>
      sessionIdFromPath((s.resolvedLocation ?? s.location).pathname),
  })
  const go = useNavigateToSession()
  const client = useQueryClient()
  const sessions = useSessions()
  const listed = Boolean(
    replacedBy && sessions.data?.sessions.some((row) => row.id === replacedBy),
  )
  useEffect(() => {
    if (!replacedBy || !id || replacedBy === id) return
    if (!listed) {
      void prefetchSession(client, replacedBy)
      trace('session-follow', {
        id: replacedBy,
        action: id,
        source: 'replaced_by',
        skipped: 'unlisted',
      })
      void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
      return
    }
    void go(id, replacedBy, 'replaced_by')
  }, [replacedBy, id, listed, client, go])
}

/**
 * Sessions list poll: `redirects: [{from,to}]`. Covers a detail URL that
 * never got replaced_by while the user stayed on `/console/sessions/$from`.
 */
export function useFollowSessionRedirect() {
  const sessions = useSessions()
  const id = useRouterState({
    select: (s) =>
      sessionIdFromPath((s.resolvedLocation ?? s.location).pathname),
  })
  const go = useNavigateToSession()
  const redirects = sessions.data?.redirects
  const list = sessions.data?.sessions
  useEffect(() => {
    if (!id || !redirects?.length) return
    const hit = redirects.find((r) => r.from === id && r.to && r.to !== id)
    if (!hit) return
    if (list) {
      const listedIds = new Set(list.map((s) => s.id))
      if (!isConsistentListRedirect(hit.from, hit.to, listedIds)) {
        trace('session-follow', {
          id: hit.to,
          action: hit.from,
          source: 'list-redirect',
          skipped: 'inconsistent-list',
        })
        return
      }
    }
    void go(hit.from, hit.to, 'list-redirect')
  }, [id, redirects, list, go])
}

/**
 * Detail poll: follows replaced_by, and moves a legacy agent-id URL to its
 * WezDeck session's URL (session-ids.ts).
 */
export function useFollowSessionDetail(
  routeId: string,
  data?: { id?: string; replaced_by?: string; wd_session?: string },
) {
  useFollowReplacement(
    data?.replaced_by ??
      (data?.wd_session && data.id && data.id !== routeId
        ? data.id
        : undefined),
  )
}
