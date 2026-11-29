import { describe, expect, it, vi } from 'vitest'

import { writeWithReceipt } from '#/lib/remote-link-rpc'

vi.mock('#/lib/remote-auth', () => ({
  refusal: (message: string) => new Error(message),
  buildSignedWriteArgs: async (
    _action: string,
    args: Record<string, unknown>,
  ) => args,
}))

describe('remote write receipt recovery', () => {
  it('returns the persisted result when the original reply times out', async () => {
    const rpc = vi
      .fn()
      .mockRejectedValueOnce(new Error('remote host did not answer in time'))
      .mockResolvedValueOnce({ status: 'done', result: { ok: true } })
    const result = await writeWithReceipt(
      'key',
      { client_op: '11111111-1111-4111-8111-111111111111' },
      rpc,
      async () => true,
      6000,
    )
    expect(result).toEqual({ ok: true })
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[1][0]).toBe('write.status')
  })

  it('never replays a write still marked started', async () => {
    const rpc = vi
      .fn()
      .mockRejectedValueOnce(new Error('remote host did not answer in time'))
      .mockResolvedValueOnce({ status: 'started' })
    await expect(
      writeWithReceipt(
        'key',
        { client_op: '22222222-2222-4222-8222-222222222222' },
        rpc,
        async () => true,
        6000,
      ),
    ).rejects.toThrow('write result pending:')
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
