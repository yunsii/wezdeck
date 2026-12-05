// covers: web/src/features/device-state.ts
// A register the host never answered (link still connecting, a timeout) is
// retried on its own; before 2026-12-05 it read as 等待批准 until 重新检查
// was tapped, and every write — seen-acks included — was held back.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('#/lib/remote-link', () => ({
  remoteLink: {
    rpc: (...args: Array<unknown>) => rpc(...args),
    subscribe: () => () => {},
    snapshot: () => ({ mode: 'connecting' }),
  },
}))
vi.mock('#/lib/device-key', () => ({
  loadDeviceKey: () => Promise.resolve({ id: 'dev-1', publicRaw: 'pk' }),
  createDeviceKey: () => Promise.resolve({ id: 'dev-1', publicRaw: 'pk' }),
}))
vi.mock('#/lib/runtime-client', () => ({
  hasLocalWrite: () => Promise.resolve(false),
}))
vi.mock('#/lib/remote-pairing', () => ({
  readPairingInvite: () => null,
  clearPairingInvite: () => {},
}))
vi.mock('#/lib/client-trace', () => ({ trace: () => {} }))

vi.stubGlobal('matchMedia', () => ({ matches: false }))
vi.stubGlobal('screen', { width: 390, height: 844 })

const { checkDevice, deviceSnapshot, retryUnconfirmed } =
  await import('#/features/device-state')

describe('device register retry', () => {
  beforeEach(() => rpc.mockReset())

  it('an unanswered register is unconfirmed, and a retry approves it', async () => {
    rpc.mockRejectedValueOnce(new Error('timeout'))
    await checkDevice()
    expect(deviceSnapshot()).toMatchObject({
      state: 'pending',
      id: 'dev-1',
      unconfirmed: true,
    })

    rpc.mockResolvedValueOnce({ state: 'approved' })
    expect(retryUnconfirmed('link-up')).toBe(true)
    await vi.waitFor(() =>
      expect(deviceSnapshot()).toEqual({ state: 'approved', id: 'dev-1' }),
    )
    // approved: nothing left to retry
    expect(retryUnconfirmed('interval')).toBe(false)
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('a host that answered pending is not retried', async () => {
    rpc.mockResolvedValueOnce({ state: 'pending' })
    await checkDevice()
    expect(deviceSnapshot()).toEqual({ state: 'pending', id: 'dev-1' })
    expect(retryUnconfirmed('interval')).toBe(false)
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('one register at a time: a retry during a slow one joins it', async () => {
    rpc.mockRejectedValueOnce(new Error('timeout'))
    await checkDevice()
    let answer: (value: unknown) => void = () => {}
    rpc.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    retryUnconfirmed('link-up')
    retryUnconfirmed('visible')
    answer({ state: 'approved' })
    await vi.waitFor(() => expect(deviceSnapshot().state).toBe('approved'))
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
