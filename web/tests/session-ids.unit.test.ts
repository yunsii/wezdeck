import { beforeEach, describe, expect, it } from 'vitest'
import {
  adoptChatDraft,
  isWDSessionId,
  mapSessionIds,
  resetSessionIds,
  sessionIdFor,
} from '../src/lib/session-ids'

// a session is named after its first chat
const S = '023a0e62'

describe('session ids (docs/session-identity.md)', () => {
  beforeEach(() => resetSessionIds())

  it('keys list rows on the WezDeck session and keeps the chat id', () => {
    const reply = mapSessionIds(
      'sessions',
      {},
      {
        sessions: [
          { id: 'ed19c73e', wd_session: S, pinned_at: 1 },
          { id: 'legacy-only' },
        ],
        creating_jobs: [
          { job: 'j', session_id: 'ed19c73e', anchor_session_id: 'ed19c73e' },
        ],
        redirects: [
          { from: '023a0e62', to: 'ed19c73e' },
          { from: 'ed19c73e', to: 'ed19c73e-next' },
        ],
      },
    ) as {
      sessions: Array<{ id: string; chat_id?: string }>
      creating_jobs: Array<{ session_id: string; anchor_session_id: string }>
      redirects: Array<{ from: string; to: string }>
    }
    expect(reply.sessions[0]).toMatchObject({ id: S, chat_id: 'ed19c73e' })
    expect(reply.sessions[1]).toEqual({ id: 'legacy-only' })
    expect(reply.creating_jobs[0]).toMatchObject({
      session_id: S,
      anchor_session_id: S,
    })
    // the first chat's id is the session's own URL: no hop; a hop from the
    // current chat to a chat not listed yet stays for the follow guard
    expect(reply.redirects).not.toContainEqual({ from: '023a0e62', to: S })
    expect(reply.redirects).toContainEqual({
      from: 'ed19c73e',
      to: 'ed19c73e-next',
    })
    expect(sessionIdFor('ed19c73e')).toBe(S)
  })

  it('maps a detail to its session unless an earlier chat was asked for', () => {
    const detail = mapSessionIds(
      'session',
      { id: S },
      {
        id: 'ed19c73e',
        wd_session: S,
        chats: [
          { id: '023a0e62', reason: 'start', current: false },
          { id: 'ed19c73e', reason: 'clear', current: true },
        ],
        outbox: [{ id: 'o1', session_id: 'ed19c73e' }],
        focus: { session_id: 'ed19c73e' },
      },
    ) as Record<string, unknown>
    expect(detail).toMatchObject({ id: S, chat_id: 'ed19c73e' })
    expect((detail.outbox as Array<{ session_id: string }>)[0].session_id).toBe(
      S,
    )
    // the local Runtime's focus payload keeps the pane's own agent id
    expect((detail.focus as { session_id: string }).session_id).toBe('ed19c73e')
    expect(sessionIdFor('023a0e62')).toBe(S)

    const earlier = mapSessionIds(
      'session',
      { id: S, chat: '023a0e62' },
      {
        id: '023a0e62',
        wd_session: S,
        read_only: true,
      },
    ) as Record<string, unknown>
    expect(earlier.id).toBe('023a0e62')
  })

  it('drops a replacement inside the same session and maps one across', () => {
    mapSessionIds('sessions', {}, { sessions: [{ id: 'new', wd_session: S }] })
    const same = mapSessionIds(
      'session',
      { id: S },
      {
        id: 'new',
        wd_session: S,
        replaced_by: 'new',
      },
    ) as Record<string, unknown>
    expect(same.replaced_by).toBeUndefined()
    const legacy = mapSessionIds(
      'session',
      { id: 'old' },
      {
        id: 'old',
        replaced_by: 'new',
      },
    ) as Record<string, unknown>
    expect(legacy.replaced_by).toBe(S)
  })

  it('maps outbox and job replies', () => {
    mapSessionIds('sessions', {}, { sessions: [{ id: 'c1', wd_session: S }] })
    const sent = mapSessionIds(
      'sent.list',
      {},
      {
        items: [{ session_id: 'c1' }, { session_id: 'other' }],
      },
    ) as { items: Array<{ session_id: string }> }
    expect(sent.items.map((i) => i.session_id)).toEqual([S, 'other'])
    const job = mapSessionIds('session.new.job', {}, { session_id: 'c1' }) as {
      session_id: string
    }
    expect(job.session_id).toBe(S)
    expect(isWDSessionId(S)).toBe(true)
    expect(isWDSessionId('c1')).toBe(false)
    expect(isWDSessionId('never-listed')).toBe(false)
  })

  it('moves a draft from a chat key to the session key once', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    }
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    })
    mapSessionIds('sessions', {}, { sessions: [{ id: 'c1', wd_session: S }] })
    const key = (id: string) => `wezdeck.draft.${id}`
    store.set(key('c1'), 'half-written')
    adoptChatDraft(S, key)
    expect(store.get(key(S))).toBe('half-written')
    expect(store.has(key('c1'))).toBe(false)
    store.set(key('c1'), 'newer')
    adoptChatDraft(S, key)
    expect(store.get(key(S))).toBe('half-written')
  })
})
