import { buildSignedWriteArgs, refusal } from './remote-auth'
import { recordRpcTiming } from './remote-link-trace'

export type Pending = {
  action: string
  startedAt: number
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export function settleRemoteReply(
  frame: {
    id?: string
    ok?: unknown
    error?: unknown
    result?: unknown
    host_ms?: unknown
  },
  via: 'websocket' | 'webrtc',
  pending: Map<string, Pending>,
  onSettled: () => void,
) {
  const entry = pending.get(frame.id ?? '')
  if (!entry) return
  pending.delete(frame.id ?? '')
  clearTimeout(entry.timer)
  recordRpcTiming({
    action: entry.action,
    via,
    clientMs: performance.now() - entry.startedAt,
    hostMs: typeof frame.host_ms === 'number' ? frame.host_ms : undefined,
    ok: frame.ok !== false,
  })
  onSettled()
  if (frame.ok === false) entry.reject(refusal(String(frame.error ?? '')))
  else entry.resolve(frame.result)
}

export async function writeWithReceipt(
  action: string,
  args: Record<string, unknown>,
  rpc: (action: string, args: Record<string, unknown>) => Promise<unknown>,
  ready: (ms: number) => Promise<boolean>,
  reconnectGraceMs: number,
) {
  const clientOp =
    typeof args.client_op === 'string' ? args.client_op : crypto.randomUUID()
  const signed = await buildSignedWriteArgs(action, {
    ...args,
    client_op: clientOp,
  })
  try {
    return await rpc(action, signed)
  } catch (error) {
    if (
      action !== 'device.hello' &&
      error instanceof Error &&
      error.message === 'remote host did not answer in time' &&
      (await ready(reconnectGraceMs))
    ) {
      const receipt = (await rpc('write.status', {
        client_op: clientOp,
      })) as { status: string; result?: unknown; error?: string }
      if (receipt.status === 'done') {
        if (receipt.error) throw new Error(receipt.error)
        return receipt.result
      }
      if (receipt.status === 'started') {
        throw new Error(`write result pending: ${clientOp}`)
      }
    }
    throw error
  }
}
