import { describe, expect, it } from 'vitest'

import {
  isFirstLevel,
  routeRank,
  transitionTypes,
} from '../src/lib/view-transition'

const nav = (
  from: string | undefined,
  to: string,
  pathChanged = from !== to,
) => ({
  fromLocation: from ? { pathname: from } : undefined,
  toLocation: { pathname: to },
  pathChanged,
})
const navAt = (
  from: string,
  fromIndex: number,
  to: string,
  toIndex: number,
) => ({
  fromLocation: { pathname: from, state: { __TSR_index: fromIndex } },
  toLocation: { pathname: to, state: { __TSR_index: toIndex } },
  pathChanged: from !== to,
})

describe('page levels', () => {
  it('sections are first level with or without the locale prefix', () => {
    // /console itself redirects to 会话: not a page of its own
    for (const p of [
      '/console/sessions',
      '/zh/console/me',
      '/console/collab',
      '/zh/console/host',
    ])
      expect(isFirstLevel(p)).toBe(true)
    for (const p of [
      '/console/sessions/abc',
      '/zh/console/collab/req-1',
      '/zh/console/host/resources',
      '/',
      '/zh',
    ])
      expect(isFirstLevel(p)).toBe(false)
  })
  // back from 工单动态 left the PWA: a phone collapsed it onto the first
  // history entry like a bottom tab, dropping the 工单 page it came from
  it('desktop-only sections are first level only on a wide screen', () => {
    const extra = [
      '/zh/console/activity',
      '/console/inbox',
      '/console/diagnostics',
    ]
    for (const p of extra) expect(isFirstLevel(p)).toBe(false) // phone
    const media = globalThis.window
    // @ts-expect-error a minimal window for isWideNow
    globalThis.window = { matchMedia: () => ({ matches: true }) }
    try {
      for (const p of extra) expect(isFirstLevel(p)).toBe(true)
    } finally {
      globalThis.window = media
    }
  })
  it('phone tabs rank left to right: sessions, tickets, host, me', () => {
    expect(routeRank('/zh/console/sessions')).toBeLessThan(
      routeRank('/zh/console/collab'),
    )
    expect(routeRank('/console/collab')).toBeLessThan(
      routeRank('/console/host'),
    )
    expect(routeRank('/console/host')).toBeLessThan(routeRank('/console/me'))
  })
})

describe('transition direction', () => {
  it('pushes a session detail but returns to the list without a snapshot', () => {
    expect(
      transitionTypes(nav('/zh/console/sessions', '/zh/console/sessions/s1')),
    ).toEqual(['forward', 'within'])
    expect(
      transitionTypes(nav('/zh/console/sessions/s1', '/zh/console/sessions')),
    ).toBe(false)
  })
  it('switching sections (sidebar / tabs) is instant: no transition', () => {
    expect(
      transitionTypes(nav('/zh/console/sessions', '/zh/console/collab')),
    ).toBe(false)
    expect(transitionTypes(nav('/zh/console/me', '/zh/console/sessions'))).toBe(
      false,
    )
    expect(
      transitionTypes(nav('/console/diagnostics', '/console/development')),
    ).toBe(false)
  })
  it('pushes host details from the host index on a phone', () => {
    expect(
      transitionTypes(nav('/zh/console/host', '/zh/console/host/resources')),
    ).toEqual(['forward', 'within'])
    expect(
      transitionTypes(nav('/zh/console/host/resources', '/zh/console/host')),
    ).toEqual(['back', 'within'])
  })
  it('one session to another keeps the split list (within)', () => {
    expect(
      transitionTypes(nav('/console/sessions/a', '/console/sessions/b')),
    ).toEqual(['fade', 'within'])
    expect(
      transitionTypes(nav('/console/sessions/a', '/console/collab/t1')),
    ).toBe(false)
  })
  it('the history position wins over depth', () => {
    expect(
      transitionTypes(navAt('/console/sessions/s1', 1, '/console/sessions', 0)),
    ).toBe(false)
    // another section is instant, back in history or not
    expect(
      transitionTypes(
        navAt('/console/me/appearance', 1, '/console/sessions', 0),
      ),
    ).toBe(false)
    expect(
      transitionTypes(navAt('/console/sessions', 0, '/console/sessions/s1', 0)),
    ).toEqual(['forward', 'within'])
    expect(
      transitionTypes(navAt('/console/sessions', 2, '/console/sessions/s1', 1)),
    ).toEqual(['back', 'within'])
  })
  it('first load, search-only and leaving the console do not animate', () => {
    expect(
      transitionTypes(nav('/console/sessions', '/console/sessions', false)),
    ).toBe(false)
    expect(transitionTypes(nav(undefined, '/console/sessions'))).toBe(false)
    expect(transitionTypes(nav('/zh', '/zh/console/sessions'))).toBe(false)
  })
})

describe('wide split', () => {
  it('switching within a section is instant: no fade through the pane', () => {
    expect(
      transitionTypes(nav('/console/sessions/a', '/console/sessions/b'), true),
    ).toBe(false)
    expect(
      transitionTypes(nav('/console/collab', '/console/collab/t1'), true),
    ).toBe(false)
  })
  it('a phone still pushes and fades', () => {
    expect(
      transitionTypes(nav('/console/sessions/a', '/console/sessions/b'), false),
    ).toEqual(['fade', 'within'])
  })
  it('creation-flow hops on a phone swap in place without fading through blank', () => {
    // form submit -> optimistic local job (0 ms in place)
    expect(
      transitionTypes(
        nav('/zh/console/sessions/new', '/zh/console/sessions/job-local-1'),
        false,
      ),
    ).toBe(false)
    // optimistic local job -> host job id
    expect(
      transitionTypes(
        nav(
          '/zh/console/sessions/job-local-1',
          '/zh/console/sessions/job-real-1',
        ),
        false,
      ),
    ).toBe(false)
    // host job -> real session handoff
    expect(
      transitionTypes(
        nav('/zh/console/sessions/job-real-1', '/zh/console/sessions/s1'),
        false,
      ),
    ).toBe(false)
    // failed job -> retry job or edit-and-resend rollback
    expect(
      transitionTypes(
        nav('/console/sessions/job-fail', '/console/sessions/job-retry'),
        false,
      ),
    ).toBe(false)
    expect(
      transitionTypes(
        nav('/zh/console/sessions/job-fail', '/zh/console/sessions/new'),
        false,
      ),
    ).toBe(false)
  })
})
