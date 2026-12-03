// covers: web/src/lib/query-provider.tsx
// The cache tiers of docs/web-ux.md §7: host snapshots, settings and reports
// open from disk; live log polls and contact suggestions stay in memory.
import { describe, expect, it } from 'vitest'

import { persistedKey } from '#/lib/query-provider'

describe('persisted query tier', () => {
  it.each([
    [['remote', 'sessions']],
    [['remote', 'session', 'a']],
    [['runtime', 'collab', 'list', {}]],
    [['runtime', 'snapshot']],
    [['runtime', 'clients']],
    [['runtime', 'wsl']],
    [['runtime', 'browser']],
    [['runtime', 'posix']],
    [['host.resources', 'history']],
    [['host.warp.status', 'remote', 'dev1']],
    [['habit-report', 'week']],
    [['habit-schedule']],
    [['scheduled-tasks']],
    [['push', 'status']],
    [['terminal-client']],
  ])('keeps %j on disk', (key) => {
    expect(persistedKey(key)).toBe(true)
  })

  it.each([
    [['remote', 'contact-suggest', 'a']],
    [['runtime', 'diagnostics', '']],
    [['web-input-metrics', 'week']],
    [['host.disk.candidates']],
    // the alert strip: an old alert must not slide in from disk
    [['host.resources']],
    [['session.delete']],
  ])('keeps %j in memory only', (key) => {
    expect(persistedKey(key)).toBe(false)
  })
})
