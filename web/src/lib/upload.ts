// Phone → host files (remote_upload.go): images are shrunk on the phone
// (long edge ≤ 1600 px, JPEG), data files (zip, csv …) go as picked, and
// every file goes up as signed chunks small enough for one DataChannel
// message, a few in flight at once; the host answers the last chunk with
// the stored file's name, which a later `send` attaches to the message.
import { hostWrite } from '#/lib/runtime-client'

const CHUNK = 36 * 1024
const LONG_EDGE = 1600

function toBase64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** A phone screenshot is megabytes of PNG; the agent reads a 1600 px JPEG fine. */
export async function shrinkImage(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('this image format cannot be read in the browser')
  }
  const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('could not encode the image')),
      'image/jpeg',
      0.82,
    )
  })
}

/** chunks in flight at once: one at a time made a 50 MB export ~1,400
 * sequential round trips; the host assembles them in any order */
const IN_FLIGHT = 4

/**
 * Upload one file; resolves to the name the host stored it under. A data
 * file (zip, csv …) passes its picked `filename`: the host types it by the
 * extension and keeps the bytes as they are.
 */
export async function uploadBlob(
  blob: Blob,
  mime: string,
  onChunk?: (done: number, total: number) => void,
  filename?: string,
) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const total = Math.max(1, Math.ceil(bytes.length / CHUNK))
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = crypto.randomUUID()
    let name = ''
    let done = 0
    let next = 0
    // one failed chunk stops the other lanes: the retry starts a new upload
    let failed = false
    if (attempt) onChunk?.(0, total)
    const lane = async () => {
      while (!failed && next < total) {
        const seq = next++
        try {
          const result = (await hostWrite('upload', {
            upload: id,
            seq,
            total,
            mime,
            ...(filename ? { filename } : {}),
            data: toBase64(bytes.subarray(seq * CHUNK, (seq + 1) * CHUNK)),
          })) as { name?: string }
          if (result.name) name = result.name
          onChunk?.((done += 1), total)
        } catch (error) {
          failed = true
          throw error
        }
      }
    }
    try {
      await Promise.all(
        Array.from({ length: Math.min(IN_FLIGHT, total) }, lane),
      )
      if (name) return name
    } catch (error) {
      if (
        attempt ||
        !/host offline|not connected|did not answer in time|write result pending/.test(
          (error as Error).message,
        )
      )
        throw error
    }
  }
  throw new Error('the upload did not finish on the host')
}
