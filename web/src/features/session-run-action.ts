import type { QueryClient } from '@tanstack/react-query'
import {
  acceptSessionOptimistic,
  applySessionOptimistic,
  rollbackSessionOptimistic,
} from '#/lib/optimistic-state'
import { hostWrite } from '#/lib/runtime-client'
import { trace } from '#/lib/client-trace'
import { markLocallyStartedNewConversation } from './session-follow'
import { followSessionReply } from './session-send-helpers'
import type { buildSessionBaseline } from './session-send-helpers'

export type WriteRunner = (
  target: string,
  job: () => Promise<void>,
  opts?: { lockComposer?: boolean; invalidate?: boolean },
) => Promise<boolean>

export function createRunSessionAction({
  target,
  baseline,
  client,
  follow,
  resolvingRef,
  write,
  onInterrupted,
  interruptNotConfirmed,
}: {
  target: string
  baseline: () => ReturnType<typeof buildSessionBaseline>
  client: QueryClient
  follow: (from: string, to: string) => void
  resolvingRef: { current: number }
  write: WriteRunner
  onInterrupted: () => void
  interruptNotConfirmed: () => string
}) {
  return (action: 'key' | 'session.restart', args: Record<string, unknown>) => {
    const op_id = crypto.randomUUID()
    const isInterrupt = action === 'key' && args.interrupt === true
    const isRestart = action === 'session.restart'
    const targetMode =
      isRestart &&
      (args.permission === 'auto' || args.permission === 'full-access')
        ? args.permission
        : undefined
    const invalidate = action !== 'key' || resolvingRef.current === 0
    if (isRestart && args.fresh === true) {
      // the old chat ends before the new one is listed (session-missing-leave)
      markLocallyStartedNewConversation(target)
    }
    if (isInterrupt || isRestart) {
      applySessionOptimistic({
        id: target,
        opId: op_id,
        kind: isRestart ? 'restart' : 'interrupt',
        targetMode,
        baseline: baseline(),
      })
    }
    return write(
      target,
      async () => {
        trace('web-write', {
          id: target,
          op_id,
          action,
          ...(targetMode ? { mode: targetMode } : null),
          stage: 'requested',
        })
        try {
          const reply = await hostWrite(action, {
            id: target,
            ...args,
            client_op: op_id,
          })
          if (action === 'session.restart' && args.fresh === true)
            await followSessionReply(follow, target, reply)
          if (
            isInterrupt &&
            reply &&
            typeof reply === 'object' &&
            'interrupted' in reply &&
            typeof reply.interrupted === 'boolean'
          ) {
            if (reply.interrupted) {
              acceptSessionOptimistic(target, op_id)
              onInterrupted()
            } else {
              rollbackSessionOptimistic(target, op_id, 'not-confirmed')
              throw new Error(interruptNotConfirmed())
            }
          } else if (isInterrupt) {
            acceptSessionOptimistic(target, op_id)
          }
          if (isRestart) acceptSessionOptimistic(target, op_id)
          if (invalidate) {
            void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
          }
          if (targetMode) {
            void client.invalidateQueries({
              queryKey: ['remote', 'agent.profiles'],
            })
          }
          trace('web-write', {
            id: target,
            op_id,
            action,
            ...(targetMode ? { mode: targetMode } : null),
            stage: 'host-accepted',
          })
        } catch (error) {
          if (isInterrupt || isRestart) {
            rollbackSessionOptimistic(target, op_id, (error as Error).message)
          }
          trace('web-write', {
            id: target,
            op_id,
            action,
            ...(targetMode ? { mode: targetMode } : null),
            stage: 'failed',
          })
          throw error
        }
      },
      { lockComposer: action === 'session.restart', invalidate },
    )
  }
}
