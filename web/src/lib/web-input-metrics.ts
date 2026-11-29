import { createStore, del, get, keys, set } from 'idb-keyval'

import { hostWrite } from './runtime-client'
import type { InputCounts } from './input-provenance'

type InputMetricEvent = InputCounts & {
  client_op: string
  scope: 'session' | 'ticket'
  form_factor: 'mobile' | 'desktop'
  at_ms: number
  submissions: 1
}

const store = () => createStore('wezdeck-input-metrics', 'pending')
let flushing = false
let installed = false

export async function queueWebInputMetrics(
  scope: 'session' | 'ticket',
  counts: InputCounts,
) {
  if (!Object.values(counts).some((value) => value > 0)) return
  const event: InputMetricEvent = {
    ...counts,
    client_op: crypto.randomUUID(),
    at_ms: Date.now(),
    scope,
    form_factor:
      window.innerWidth < 768 && matchMedia('(pointer: coarse)').matches
        ? 'mobile'
        : 'desktop',
    submissions: 1,
  }
  try {
    await set(event.client_op, event, store())
  } catch {
    // Even without IndexedDB, try once; the composer submission must not fail here.
    try {
      await hostWrite('input.metrics.record', event)
    } catch {
      // The browser cannot retain the event when local storage is blocked.
    }
    return
  }
  void flushWebInputMetrics()
}

export async function flushWebInputMetrics() {
  if (flushing) return
  flushing = true
  try {
    for (const key of await keys(store())) {
      if (typeof key !== 'string') continue
      const event = await get<InputMetricEvent>(key, store())
      if (!event) continue
      try {
        await hostWrite('input.metrics.record', event)
        await del(key, store())
      } catch {
        break
      }
    }
  } catch {
    // IndexedDB unavailable; a later visit can retry the pending queue.
  } finally {
    flushing = false
  }
}

export function installWebInputMetricsQueue() {
  if (installed) return
  installed = true
  void flushWebInputMetrics()
  window.setInterval(() => void flushWebInputMetrics(), 10_000)
  window.addEventListener('online', () => void flushWebInputMetrics())
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void flushWebInputMetrics()
  })
}
