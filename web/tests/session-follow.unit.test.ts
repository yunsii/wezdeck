// covers: web/src/features/session-follow.ts
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  canFollowSession,
  clearLocallyStartedNewConversation,
  consumeLocallyStartedNewConversation,
  isConsistentListRedirect,
  isPendingResolution,
  markLocallyStartedNewConversation,
  resetSessionFollowState,
  sessionIdFromPath,
} from '#/features/session-follow'
import {
  getPendingForTest,
  seedQueuedPending,
  transferPending,
} from '#/features/session-send'
import { followSessionReply } from '#/features/session-send-helpers'

it('waits for a fresh write to finish following the new session', async () => {
  let release: () => void = () => undefined
  const destination = new Promise<void>((resolve) => {
    release = resolve
  })
  const follow = vi.fn(() => destination)
  let settled = false
  const task = followSessionReply(follow, 'old', { session_id: 'pending-new' })
  void task.then(() => {
    settled = true
  })
  expect(follow).toHaveBeenCalledWith('old', 'pending-new')
  expect(settled).toBe(false)
  release()
  await task
  expect(settled).toBe(true)
})

describe('session follow path', () => {
  it('reads the session id only on a detail URL', () => {
    expect(
      sessionIdFromPath(
        '/zh/console/sessions/01a2160d-bc12-74a3-98df-29461c621823',
      ),
    ).toBe('01a2160d-bc12-74a3-98df-29461c621823')
    expect(sessionIdFromPath('/console/sessions/demo-next')).toBe('demo-next')
    expect(sessionIdFromPath('/zh/console/sessions')).toBeUndefined()
    expect(sessionIdFromPath('/zh/console/collab/t1')).toBeUndefined()
  })
})

describe('local new conversation feedback', () => {
  afterEach(() => resetSessionFollowState())

  it('consumes the initiating page marker once when the session follows', () => {
    markLocallyStartedNewConversation('old')
    expect(consumeLocallyStartedNewConversation('old')).toBe(true)
    expect(consumeLocallyStartedNewConversation('old')).toBe(false)
  })

  it('does not suppress a later external follow after a failed write', () => {
    markLocallyStartedNewConversation('old')
    clearLocallyStartedNewConversation('old')
    expect(consumeLocallyStartedNewConversation('old')).toBe(false)
  })
})

describe('canFollowSession', () => {
  afterEach(() => resetSessionFollowState())

  it('allows a first handoff', () => {
    expect(canFollowSession('old', 'new', new Set())).toBe(true)
  })

  it('refuses a hop onto a session already left via follow (A↔B)', () => {
    const left = new Set(['a'])
    expect(canFollowSession('a', 'b', left)).toBe(true)
    left.add('a')
    expect(canFollowSession('b', 'a', left)).toBe(false)
  })

  it('refuses a longer cycle back to an earlier from', () => {
    const left = new Set(['a', 'b'])
    expect(canFollowSession('c', 'a', left)).toBe(false)
    expect(canFollowSession('c', 'd', left)).toBe(true)
  })

  it('refuses empty or identical ids', () => {
    expect(canFollowSession('', 'b', new Set())).toBe(false)
    expect(canFollowSession('a', 'a', new Set())).toBe(false)
  })
})

describe('isConsistentListRedirect', () => {
  it('only follows redirects from an unlisted id to a live listed id', () => {
    const listed = new Set(['live-a', 'live-b'])
    expect(isConsistentListRedirect('old-a', 'live-a', listed)).toBe(true)
    expect(isConsistentListRedirect('live-a', 'pending-z', listed)).toBe(false)
    expect(isConsistentListRedirect('live-a', 'live-b', listed)).toBe(false)
    expect(isConsistentListRedirect('old-a', 'pending-z', listed)).toBe(false)
  })
})

describe('pending session resolution', () => {
  it('recognizes pending-* to real session id transitions only', () => {
    expect(isPendingResolution('pending-123', 'real-456')).toBe(true)
    expect(isPendingResolution('pending-123', 'pending-456')).toBe(false)
    expect(isPendingResolution('old-123', 'pending-456')).toBe(false)
    expect(isPendingResolution('old-123', 'real-456')).toBe(false)
  })

  it('transfers queued optimistic messages from pending-* to the real id', () => {
    const from = 'pending-transfer-test'
    const to = 'real-transfer-test'
    seedQueuedPending(from, 'first prompt after /new')
    expect(getPendingForTest(from)).toHaveLength(1)
    transferPending(from, to)
    expect(getPendingForTest(from)).toHaveLength(0)
    expect(getPendingForTest(to)).toHaveLength(1)
    expect(getPendingForTest(to)[0]?.text).toBe('first prompt after /new')
    expect(getPendingForTest(to)[0]?.after).toBe(0)
  })
})
