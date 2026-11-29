import type { QueryClient } from '@tanstack/react-query'

import { hostWrite } from '#/lib/runtime-client'
import { trace } from '#/lib/client-trace'
import type { Detail } from './session-detail-types'
import type { DeferredRecord } from './session-deferred'
import type { Pending } from './chat-pending'
import type { DeliveryPolicy } from './session-delivery-options'

export async function updateDeferredTiming(
  id: string,
  deferredId: string,
  policy: 'after_turn' | 'after_review',
  client: QueryClient,
  onError: (error: string) => void,
) {
  try {
    const reply = (await hostWrite('deferred.policy', {
      id: deferredId,
      policy,
    })) as { item: DeferredRecord }
    client.setQueryData<Detail>(['remote', 'session', id], (old) =>
      old
        ? {
            ...old,
            deferred: old.deferred?.map((record) =>
              record.id === reply.item.id ? reply.item : record,
            ),
          }
        : old,
    )
    trace('web-write', {
      id,
      action: 'deferred-policy',
      policy,
      stage: 'accepted',
    })
  } catch (error) {
    onError((error as Error).message)
  } finally {
    void client.invalidateQueries({ queryKey: ['remote', 'session', id] })
  }
}

async function releaseDeferredMessage(
  id: string,
  deferredId: string,
  client: QueryClient,
  onRelease: () => void,
  onError: (error: string) => void,
): Promise<boolean> {
  try {
    await hostWrite('deferred.release', { id: deferredId })
    onRelease()
    void client.invalidateQueries({ queryKey: ['remote', 'sent'] })
    return true
  } catch (error) {
    onError((error as Error).message)
    return false
  } finally {
    void client.invalidateQueries({ queryKey: ['remote', 'session', id] })
  }
}

export function createPendingTimingActions({
  id,
  client,
  onRelease,
  onError,
  resendOther,
}: {
  id: string
  client: QueryClient
  onRelease: (item: Pending) => void
  onError: (error: string) => void
  resendOther: (item: Pending) => Promise<boolean>
}) {
  const resend = (item: Pending): Promise<boolean> =>
    item.deferredId
      ? releaseDeferredMessage(
          id,
          item.deferredId,
          client,
          () => onRelease(item),
          onError,
        )
      : resendOther(item)
  const changeTiming = (item: Pending, policy: DeliveryPolicy) => {
    if (!item.deferredId) return
    if (policy === 'immediate') void resend(item)
    else void updateDeferredTiming(id, item.deferredId, policy, client, onError)
  }
  return { resend, changeTiming }
}
