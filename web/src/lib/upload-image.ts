// Images read back from the host for the conversation: phone attachments
// (`upload.get`, remote_upload_get.go) and images embedded base64 in a Claude
// transcript (`session.image`, remote_image.go). The host only sends the
// original, in 48 KB chunks; the page makes the thumbnail itself
// (createImageBitmap + canvas: the browser decodes webp and refuses what it
// cannot afford, the host no longer decodes anything). The original is kept
// for the page's lifetime (the viewer reuses it); the thumbnail, a small
// JPEG data URL, rides the persisted query cache — neither changes under its
// name / ref.
import { useQuery } from '@tanstack/react-query'

import { hostRead } from '#/lib/runtime-client'

import { cacheUpload, readCachedUpload } from './upload-image-cache'

export type ImageSource =
  | { kind: 'upload'; name: string; ticket?: string }
  | { kind: 'session'; id: string; ref: string }
  /** an image file opened in the file viewer (session.file raw, session_file_image.go) */
  | { kind: 'file'; id: string; path: string; mtime?: number }

type Chunk = { mime: string; size: number; offset: number; data: string }

const decode = (data: string) =>
  Uint8Array.from(atob(data), (c) => c.charCodeAt(0))

const sourceKey = (src: ImageSource) =>
  src.kind === 'upload'
    ? src.ticket
      ? `u:${src.ticket}:${src.name}`
      : `u:${src.name}`
    : src.kind === 'file'
      ? `f:${src.id}:${src.path}:${src.mtime ?? 0}`
      : `s:${src.id}:${src.ref}`

const call = (src: ImageSource, extra: Record<string, unknown>) =>
  src.kind === 'upload'
    ? hostRead('upload.get', {
        name: src.name,
        ...(src.ticket ? { ticket: src.ticket } : {}),
        ...extra,
      })
    : src.kind === 'file'
      ? hostRead('session.file', {
          id: src.id,
          path: src.path,
          raw: true,
          ...extra,
        })
      : hostRead('session.image', { id: src.id, ref: src.ref, ...extra })

/** The host said the file is gone (uploads are kept 30 days); not worth retrying. */
export const isGone = (error: unknown) =>
  /no longer on the host|not found/i.test(
    String((error as Error | null)?.message),
  )

/** long edge of a thumbnail, in image pixels (sharp at 2× for a ~360 px box) */
const THUMB_EDGE = 720

/** a JPEG data URL of the image scaled to THUMB_EDGE on its long edge */
export async function makeThumb(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = Math.min(
      1,
      THUMB_EDGE / Math.max(bitmap.width, bitmap.height, 1),
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('cannot draw the image')
    // a transparent PNG would turn black in a JPEG
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return {
      url: canvas.toDataURL('image/jpeg', 0.82),
      width: bitmap.width,
      height: bitmap.height,
    }
  } finally {
    bitmap.close()
  }
}

export function useImageThumb(src: ImageSource) {
  return useQuery({
    queryKey: ['remote', 'image-thumb', sourceKey(src)],
    enabled: typeof window !== 'undefined',
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    // a page that just opened may ask before the link is up: keep trying
    retry: (count, error) => !isGone(error) && count < 6,
    retryDelay: (count) => Math.min(8_000, 600 * 2 ** count),
    queryFn: async () => makeThumb(await loadImageBlob(src)),
  })
}

export const thumbQueryKey = (src: ImageSource) => [
  'remote',
  'image-thumb',
  sourceKey(src),
]

const READS_IN_FLIGHT = 4

const originals = new Map<string, Promise<Blob>>()

/** The original image, fetched once per page in 48 KB chunks. */
export function loadImageBlob(src: ImageSource): Promise<Blob> {
  const key = sourceKey(src)
  let pending = originals.get(key)
  if (!pending) {
    pending = (async () => {
      if (src.kind === 'upload') {
        const cached = await readCachedUpload(key)
        if (cached) return cached
      }
      const first = (await call(src, { offset: 0 })) as Chunk
      const head = decode(first.data)
      const parts = [head]
      // the first answer tells the size and the host's chunk length; the
      // rest comes a few at a time (an 8 MB original is ~170 round trips)
      const count = head.length ? Math.ceil(first.size / head.length) : 1
      let next = 1
      let failed = false
      const lane = async () => {
        while (!failed && next < count) {
          const n = next++
          const offset = n * head.length
          try {
            const c = (await call(src, { offset })) as Chunk
            const part = decode(c.data)
            if (part.length !== Math.min(head.length, first.size - offset))
              throw new Error('the image changed while it was read')
            parts[n] = part
          } catch (error) {
            failed = true
            throw error
          }
        }
      }
      await Promise.all(Array.from({ length: READS_IN_FLIGHT }, lane))
      const blob = new Blob(parts, { type: first.mime })
      if (src.kind === 'upload') cacheUpload(key, blob)
      return blob
    })()
    pending.catch(() => originals.delete(key))
    originals.set(key, pending)
  }
  return pending
}

const originalUrls = new Map<string, string | Promise<string>>()

/** Keep the exact bytes just sent so this page can display them immediately. */
export function rememberUploadedImage(name: string, blob: Blob) {
  const key = sourceKey({ kind: 'upload', name })
  originals.set(key, Promise.resolve(blob))
  cacheUpload(key, blob)
  originalUrls.set(key, URL.createObjectURL(blob))
}

export function localImagePreview(src: ImageSource) {
  const url = originalUrls.get(sourceKey(src))
  return typeof url === 'string' ? url : undefined
}

/** Object URL of the original image (fetched once per page). */
export function loadImageOriginal(src: ImageSource): Promise<string> {
  const key = sourceKey(src)
  let url = originalUrls.get(key)
  if (!url) {
    url = loadImageBlob(src).then((blob) => URL.createObjectURL(blob))
    url.catch(() => originalUrls.delete(key))
    originalUrls.set(key, url)
  }
  return Promise.resolve(url)
}
