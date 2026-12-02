// Ask the browser to keep this origin's storage (the IndexedDB query cache,
// drafts) instead of treating it as evictable under storage pressure or after
// a week unused (Safari). Chrome grants it to installed / engaged apps
// silently; Firefox may ask once. Asked once per page load, only when not
// already granted; the answer and the usage / quota land in web-client.log
// as `query-cache action=durable` (docs/web-pwa.md "Offline data").
import { trace } from './client-trace'

let asked = false

export async function requestDurableStorage() {
  if (asked || typeof navigator === 'undefined') return
  asked = true
  // older WebViews and insecure origins lack parts of it
  const storage = (navigator as { storage?: Partial<StorageManager> }).storage
  if (!storage?.persisted || !storage.persist) {
    trace('query-cache', { action: 'durable', state: 'unsupported' })
    return
  }
  try {
    const already = await storage.persisted()
    const granted = already || (await storage.persist())
    const estimate = storage.estimate
      ? await storage.estimate().catch(() => undefined)
      : undefined
    trace('query-cache', {
      action: 'durable',
      state: already ? 'already' : granted ? 'granted' : 'denied',
      // bytes used / allowed for this origin
      length: estimate?.usage ?? -1,
      total: estimate?.quota ?? -1,
    })
  } catch (error) {
    trace('query-cache', {
      action: 'durable',
      state: 'failed',
      reason: error instanceof Error ? error.name : 'unknown',
    })
  }
}
