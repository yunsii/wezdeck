// covers: web/src/features/session-search-store.ts
// 让 agent 找 outlives the search sheet and the page; recent searches.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SearchRecent } from '#/features/session-global-search-types'

const host = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('#/lib/runtime-client', () => ({
  hostRead: host.read,
  hostWrite: host.write,
}))
vi.mock('#/lib/client-trace', () => ({ trace: vi.fn() }))

const KEY = 'wezdeck-session-search-recent'
const stored = () =>
  JSON.parse(localStorage.getItem(KEY) ?? '[]') as Array<SearchRecent>
const job = (stage: string, items: Array<unknown> = []) => ({
  job: { job: 'j1', stage, items, candidates: 3, created_at: Date.now() },
})
/** a fresh page: module state gone, localStorage kept */
async function page() {
  vi.resetModules()
  return import('#/features/session-search-store')
}

beforeEach(() => {
  vi.useFakeTimers()
  host.read.mockReset()
  host.write.mockReset()
  const data = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  }
})

describe('session search store', () => {
  it('follows a search across a failed read and a reload, then reuses it', async () => {
    host.write.mockResolvedValue({ job: 'j1' })
    host.read.mockResolvedValue(job('running'))
    const first = await page()
    first.askAgent(' zod 升级 ')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(stored()).toMatchObject([
      { kind: 'agent', q: 'zod 升级', stage: 'running', job: 'j1' },
    ])

    const second = await page()
    const ended = vi.fn()
    second.onAskSettled(ended)
    host.read.mockReset()
    host.read.mockRejectedValueOnce(new Error('link closed'))
    host.read.mockResolvedValue(job('done', [{ key: 'a' }]))
    second.resumeAsks()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(ended).toHaveBeenCalledOnce()
    expect(stored()).toMatchObject([{ stage: 'done', n: 1, seen: false }])

    // the same question again: no second model call
    second.askAgent('ZOD  升级')
    await vi.advanceTimersByTimeAsync(10)
    expect(host.write).toHaveBeenCalledOnce()
    second.askAgent('zod 升级', true)
    await vi.advanceTimersByTimeAsync(10)
    expect(host.write).toHaveBeenLastCalledWith('session.search.ask', {
      q: 'zod 升级',
      fresh: true,
    })
  })

  it('a search the host no longer knows fails instead of polling on', async () => {
    host.write.mockResolvedValue({ job: 'j1' })
    host.read.mockRejectedValue(new Error('job not found'))
    const store = await page()
    store.askAgent('x')
    await vi.advanceTimersByTimeAsync(10)
    expect(stored()).toMatchObject([{ stage: 'failed' }])
  })

  it('keeps recent words once, newest first, and running searches on clear', async () => {
    host.write.mockResolvedValue({ job: 'j1' })
    host.read.mockResolvedValue(job('running'))
    const store = await page()
    store.askAgent('还在找')
    await vi.advanceTimersByTimeAsync(10)
    for (let i = 0; i < 12; i++) store.rememberSearch(`w${i}`)
    store.rememberSearch('W5')
    const words = stored().filter((r) => r.kind === 'word')
    expect(words[0].q).toBe('W5')
    expect(words.filter((r) => r.q.toLowerCase() === 'w5')).toHaveLength(1)
    expect(stored().some((r) => r.q === '还在找')).toBe(true)
    store.clearRecents()
    expect(stored().map((r) => r.q)).toEqual(['还在找'])
  })
})
