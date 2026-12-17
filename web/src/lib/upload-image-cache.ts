import { trace } from './client-trace'
import { forcedRemote, relayBase, roomQuery } from './remote-pairing'

const CACHE_NAME = 'wezd-upload-originals-v1'
const MAX_ENTRIES = 32
// the host's limit for an image: any of them may be read back
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
let writes = Promise.resolve()

function cacheKey(key: string) {
  const url = new URL('/.wezdeck-cache/upload', location.origin)
  url.searchParams.set('relay', relayBase() + roomQuery())
  url.searchParams.set('mode', forcedRemote() ? 'remote' : 'auto')
  url.searchParams.set('image', key)
  return url.href
}

export async function readCachedUpload(key: string) {
  if (typeof caches === 'undefined') return
  try {
    const cache = await caches.open(CACHE_NAME)
    const url = cacheKey(key)
    const hit = await cache.match(url)
    if (!hit) return
    if (Number(hit.headers.get('x-cached-at')) < Date.now() - MAX_AGE_MS) {
      await cache.delete(url)
      return
    }
    const blob = await hit.blob()
    trace('image-cache', { outcome: 'hit' })
    return blob
  } catch {
    trace('image-cache', { outcome: 'read-unavailable' })
  }
}

export function cacheUpload(key: string, blob: Blob) {
  if (typeof caches === 'undefined' || blob.size > MAX_IMAGE_BYTES) return
  const url = cacheKey(key)
  writes = writes
    .then(async () => {
      const cache = await caches.open(CACHE_NAME)
      // Reinsert so the oldest write remains first in Cache.keys().
      await cache.delete(url)
      const keys = await cache.keys()
      const overflow = keys.length - MAX_ENTRIES + 1
      if (overflow > 0)
        await Promise.all(
          keys.slice(0, overflow).map((old) => cache.delete(old)),
        )
      await cache.put(
        url,
        new Response(blob, {
          headers: { 'x-cached-at': String(Date.now()) },
        }),
      )
    })
    .catch(() => trace('image-cache', { outcome: 'write-unavailable' }))
}
