import {
  LINK_DROPPED,
  OPEN_ACTIONS,
  buildSignedWriteArgs,
  refusal,
} from './remote-auth'
import { recordLinkEvent, recordRpcTiming } from './remote-link-trace'
import type { RemoteMode } from './remote-link-trace'

export type Pending = {
  action: string
  startedAt: number
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** the relay socket it went out on; unset when sent over WebRTC */
  ws?: WebSocket
}

/** resolves true once the link is up (websocket or webrtc), false at timeout */
export function waitUntilUp(
  mode: () => RemoteMode,
  subscribe: (fn: () => void) => () => void,
  timeoutMs: number,
) {
  const up = () => mode() === 'websocket' || mode() === 'webrtc'
  if (up()) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer)
      off()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    const off = subscribe(() => {
      if (up()) done(true)
    })
  })
}

/**
 * The relay socket `ws` died: its answers will never arrive. Fail the reads
 * still waiting on it at once with LINK_DROPPED, so rpc() resends them on the
 * next socket instead of waiting out RPC_TIMEOUT_MS (2026-12-04: 96% of rpc
 * timeouts came within 11 s of a reconnect). Writes keep waiting: they may
 * have run, and writeWithReceipt asks write.status after the timeout.
 */
export function dropInflightReads(
  pending: Map<string, Pending>,
  ws: WebSocket | undefined,
  reason: string,
  onDrop?: (id: string) => void,
): Array<string> {
  if (!ws) return []
  const actions: Array<string> = []
  for (const [id, entry] of pending) {
    if (entry.ws !== ws || OPEN_ACTIONS.has(entry.action)) continue
    pending.delete(id)
    clearTimeout(entry.timer)
    onDrop?.(id)
    actions.push(entry.action)
    entry.reject(new Error(LINK_DROPPED))
  }
  if (actions.length) recordLinkEvent('rpc_resend', { reason, actions })
  return actions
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
