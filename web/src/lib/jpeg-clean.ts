// Take a photo's metadata out of a JPEG without touching its picture: the
// pixels are copied byte for byte, so a long screenshot keeps its size and
// its small text (redrawing one on a canvas shrank it to 4096 px and
// compressed it again, 2026-12-25).

const ascii = (bytes: Uint8Array, from: number, length: number) =>
  String.fromCharCode(...bytes.subarray(from, from + length))

/** 1 (upright) unless the Exif block's first directory says otherwise */
function orientation(exif: Uint8Array) {
  const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength)
  const little = ascii(exif, 0, 2) === 'II'
  const ifd = view.getUint32(4, little)
  const count = view.getUint16(ifd, little)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (view.getUint16(entry, little) === 0x0112)
      return view.getUint16(entry + 8, little)
  }
  return 1
}

/** what the picture needs to look right: JFIF, its colour profile, Adobe's
 * colour transform; every other APPn (Exif, XMP, IPTC …) and comments go */
const keeps = (marker: number, bytes: Uint8Array, body: number) =>
  !((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) ||
  marker === 0xe0 ||
  (marker === 0xe2 && ascii(bytes, body, 11) === 'ICC_PROFILE') ||
  (marker === 0xee && ascii(bytes, body, 5) === 'Adobe')

/**
 * The JPEG without its metadata; null when it cannot be done this way: the
 * picture is stored rotated (only the metadata says so) or the file does not
 * parse. Ends at the picture's end marker: phones append a motion clip or a
 * second image there, with metadata of its own.
 */
export function cleanJpeg(bytes: Uint8Array<ArrayBuffer>) {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    if (view.getUint16(0) !== 0xffd8) return null
    const parts = [bytes.subarray(0, 2)]
    let at = 2
    let scanned = false
    for (;;) {
      if (view.getUint8(at) !== 0xff) return null
      const marker = view.getUint8(at + 1)
      if (marker === 0xff) {
        at += 1 // fill byte
        continue
      }
      if (marker === 0xd9) {
        if (!scanned) return null
        parts.push(bytes.subarray(at, at + 2))
        return new Blob(parts, { type: 'image/jpeg' })
      }
      const length = view.getUint16(at + 2)
      let end = at + 2 + length
      if (length < 2 || end > bytes.length) return null
      const body = at + 4
      if (
        marker === 0xe1 &&
        ascii(bytes, body, 6) === 'Exif\0\0' &&
        orientation(bytes.subarray(body + 6, end)) !== 1
      )
        return null
      if (marker === 0xda) {
        scanned = true
        // compressed data runs to the next real marker: FF 00 is a data
        // byte, FF D0–D7 are restart points inside it
        for (;;) {
          end = bytes.indexOf(0xff, end)
          if (end < 0) return null
          const next = view.getUint8(end + 1)
          if (next === 0 || (next >= 0xd0 && next <= 0xd7)) end += 2
          else break
        }
      }
      if (keeps(marker, bytes, body)) parts.push(bytes.subarray(at, end))
      at = end
    }
  } catch {
    return null // an offset past the end: truncated or malformed
  }
}
