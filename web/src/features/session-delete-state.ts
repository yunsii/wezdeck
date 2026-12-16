import {
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'

import { useCallback, useEffect, useRef } from 'react'

import {
  applySessionsListOverlay,
  reconcileSessionsList,
  useAllSessionOptimistics,
} from '#/lib/optimistic-state'
import { hostRead } from '#/lib/runtime-client'
import type { SpawnGroup, SpawnProposal } from './session-spawn'
import type { SessionCard } from './session-card'
import { setInboxTags } from './session-views'
import type { Detail } from './session-detail-types'
import type { NewSessionJob } from './session-new-route'
import type { RepoCapacity } from './repo-links-model'

export const sessionDeleteKey = ['session.delete'] as const
export const LAST_SESSION_KEY = 'wezdeck-last-session'

const MISSING_TTL_MS = 30_000
const missingSessions = new Map<string, number>()

export const isMissingSessionError = (error: unknown) =>
  /session not found|ended or not tracked/i.test(
    error instanceof Error ? error.message : String(error ?? ''),
  )

export function markSessionMissing(id: string) {
  if (id) missingSessions.set(id, Date.now() + MISSING_TTL_MS)
}

export function clearSessionMissing(id: string) {
  missingSessions.delete(id)
}

export function isSessionMissing(id: string, detailError?: unknown) {
  if (detailError && isMissingSessionError(detailError)) return true
  const until = missingSessions.get(id)
  if (until === undefined) return false
  if (Date.now() > until) {
    missingSessions.delete(id)
    return false
  }
  return true
}

export type SessionsReply = {
  sessions: Array<SessionCard>
  host_epoch?: string
  creating_jobs?: Array<NewSessionJob>
  /** split groups with members that are not sessions yet (session-spawn.ts) */
  spawn_groups?: Array<SpawnGroup>
  /** splits agents propose, waiting for you */
  spawn_proposals?: Array<SpawnProposal>
  /** repo_root → linked worktrees vs the host limit, only when near it */
  repo_capacity?: Record<string, RepoCapacity>
  /** repo key → row keys in list order (host chat_order.go) */
  chat_order?: Record<string, Array<string>>
  /** user tag → colour, shared by every session (session-tag-colors.tsx) */
  tag_colors?: Record<string, string>
  /** tags whose sessions show in 收件箱's 待跟进 group (session-views.ts) */
  inbox_tags?: Array<string>
  /** repo label → its look; icon is a hash for `repo.icon` (repo-looks.ts) */
  repo_looks?: Record<string, { icon?: string; text?: string; color?: string }>
}

export type SessionDeleteRequest = {
  id: string
  decision?: 'keep' | 'discard'
  expectedHead?: string
  expectedStatus?: string
}
export type SessionDeleteReply = {
  worktree_outcome?: string
  worktree_reason?: string
  needs_confirmation?: boolean
  worktree?: string
  reason?: 'dirty' | 'undelivered' | 'unverified'
  can_discard?: boolean
  expected_head?: string
  expected_status?: string
}

export function nextSessionAfterDelete(
  rows: Array<Pick<SessionCard, 'id' | 'worktree'>>,
  session: Pick<SessionCard, 'id' | 'worktree'>,
) {
  return (
    rows.find(
      (row) =>
        row.id !== session.id &&
        session.worktree &&
        row.worktree === session.worktree,
    )?.id ?? rows.find((row) => row.id !== session.id)?.id
  )
}

export function hideDeletedSessions(data: SessionsReply, ids: Set<string>) {
  if (!data.sessions.some((row) => ids.has(row.id))) return data
  return { ...data, sessions: data.sessions.filter((row) => !ids.has(row.id)) }
}

export function useSessionDeletePending(id: string) {
  return (
    useMutationState({
      filters: {
        mutationKey: sessionDeleteKey,
        status: 'pending',
        predicate: (mutation) =>
          (mutation.state.variables as SessionDeleteRequest).id === id,
      },
    }).length > 0
  )
}

export function useSessions() {
  const client = useQueryClient()
  const overlays = useAllSessionOptimistics()
  const hasActiveListOverlay = [...overlays.values()].some(
    (item) => !item.settledOn?.list,
  )
  const hasOverlaysRef = useRef(hasActiveListOverlay)
  hasOverlaysRef.current = hasActiveListOverlay
  const select = useCallback(
    (data: SessionsReply) => applySessionsListOverlay(data, overlays),
    [overlays],
  )
  const query = useQuery({
    queryKey: ['remote', 'sessions'],
    enabled: typeof window !== 'undefined',
    refetchInterval: () => (hasOverlaysRef.current ? 1_500 : 5_000),
    queryFn: () => hostRead('sessions', {}) as Promise<SessionsReply>,
    select,
  })
  // before anything reads the views this render (session-views sectionOf)
  setInboxTags(query.data?.inbox_tags)
  useEffect(() => {
    if (overlays.size === 0) return
    const raw = client.getQueryData<SessionsReply>(['remote', 'sessions'])
    if (!raw?.sessions.length) return
    reconcileSessionsList(raw.sessions, Date.now(), {
      getDetail: (sid) =>
        client.getQueryData<Detail>(['remote', 'session', sid]),
    })
  }, [client, query.dataUpdatedAt, overlays])
  return query
}
