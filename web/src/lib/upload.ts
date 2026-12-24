// Phone → host files (remote_upload.go): images go as picked up to
// 8 MB (prepareImage has the exceptions), data files (zip, csv …) go as picked, and
// every file goes up as signed chunks small enough for one DataChannel
// message, a few in flight at once; the host answers the last chunk with
// the stored file's name, which a later `send` attaches to the message.
import { trace } from '#/lib/client-trace'
import { cleanJpeg } from '#/lib/jpeg-clean'
import { hostWrite } from '#/lib/runtime-client'

const CHUNK = 36 * 1024
/** uploadFileMax in remote_upload.go */
const IMAGE_MAX = 8 * 1024 * 1024
const LONG_EDGE = 1600
/** iOS draws nothing on a canvas over 4096 × 4096 px */
const PHOTO_EDGE = 4096

function toBase64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** The type the bytes say, for the formats that go up as picked; the host
 * checks the same magic bytes and refuses a .png that is really a JPEG. */
function sniffImage(head: Uint8Array) {
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...head.subarray(from, to))
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    return 'image/jpeg'
  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return ''
}

/** A camera photo's Exif block holds its rotation and often where it was
 * taken; it sits in the first segments of the JPEG. */
const hasExif = (head: Uint8Array) =>
  String.fromCharCode(...head).includes('Exif\0\0')

async function encodeJpeg(file: Blob, edge: number, quality: number) {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('this image format cannot be read in the browser')
  }
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('could not encode the image')),
      'image/jpeg',
      quality,
    )
  })
}

/**
 * The image to send, typed by its content. PNG, JPEG and WebP within the
 * host's limit go as picked: shrinking made a long screenshot unreadable.
 * A photo with Exif loses its metadata (its location) but no pixel; one
 * stored rotated is redrawn upright. Anything else, or too large, becomes a small JPEG.
 */
export async function prepareImage(file: Blob): Promise<Blob> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
  const mime = sniffImage(head)
  let how = 'shrunk'
  let out: Blob | undefined
  if (mime && file.size <= IMAGE_MAX) {
    if (mime === 'image/jpeg' && hasExif(head)) {
      out = cleanJpeg(new Uint8Array(await file.arrayBuffer())) ?? undefined
      if (out) how = 'cleaned'
      else {
        const photo = await encodeJpeg(file, PHOTO_EDGE, 0.92)
        if (photo.size <= IMAGE_MAX) {
          how = 'photo'
          out = photo
        }
      }
    } else {
      how = 'original'
      out = file.slice(0, file.size, mime)
    }
  }
  out ??= await encodeJpeg(file, LONG_EDGE, 0.82)
  trace('image-upload', { how, picked: file.size, sent: out.size })
  return out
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
