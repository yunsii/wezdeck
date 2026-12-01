import type { CollabOrigin } from '#/lib/runtime-contract'

/** Allow only http(s) URLs for external origin links rendered in ticket views. */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const trimmed = url.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href
    }
    return null
  } catch {
    return null
  }
}

export function formatOriginLabel(
  origin: CollabOrigin | null | undefined,
): string {
  if (!origin) return ''
  const parts: Array<string> = []
  const system = origin.system?.trim()
  const label = origin.label?.trim()
  if (system) parts.push(system)
  if (label && label !== system) {
    parts.push(label)
  } else if (origin.id != null && String(origin.id).trim()) {
    parts.push(`#${String(origin.id).trim()}`)
  }
  const flow = (origin as Record<string, unknown>).flow
  const step = (origin as Record<string, unknown>).step
  if (flow != null && String(flow).trim() && !label) {
    parts.push(`flow #${String(flow).trim()}`)
  }
  if (step != null && String(step).trim() && !label) {
    parts.push(`step ${String(step).trim()}`)
  }
  if (parts.length > 0) return parts.join(' · ')
  return safeExternalUrl(origin.url) ?? ''
}
