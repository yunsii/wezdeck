// Parse and safely rewrite `file://` links inside Markdown replies into
// in-app fragment markers (`#wd-file:...`) before rehype-sanitize / harden,
// so browsers never touch the native `file:` protocol while Web Console
// sessions can open host artifacts, plans, and source files via `session.file`.

export type HostFileTarget = {
  path: string
  lineStart?: number
  lineEnd?: number
}

const HASH_PREFIX = '#wd-file:'
const LINE_FRAG = /#L(\d+)(?:-L?(\d+))?$/

/** Parse a `file:///abs/path[#L10[-L20]]` href into a host file target. */
export function parseHostFileHref(href: string): HostFileTarget | null {
  const trimmed = href.trim()
  if (!trimmed.toLowerCase().startsWith('file://')) return null
  let rest = trimmed
  let lineStart: number | undefined
  let lineEnd: number | undefined
  const frag = LINE_FRAG.exec(rest)
  if (frag) {
    lineStart = Number(frag[1])
    if (frag[2]) lineEnd = Number(frag[2])
    rest = rest.slice(0, frag.index)
  }
  let url: URL
  try {
    url = new URL(rest)
  } catch {
    return null
  }
  if (url.protocol !== 'file:') return null
  if (url.hostname && url.hostname !== 'localhost') return null
  let path: string
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (!path || path.includes('\0') || path.length > 1024) return null
  return {
    path,
    ...(lineStart && lineStart > 0 ? { lineStart } : {}),
    ...(lineEnd && lineEnd > 0 ? { lineEnd } : {}),
  }
}

export function encodeHostFileHash(target: HostFileTarget): string {
  const params = new URLSearchParams({ p: target.path })
  if (target.lineStart && target.lineStart > 0) {
    params.set('s', String(target.lineStart))
  }
  if (target.lineEnd && target.lineEnd > 0) {
    params.set('e', String(target.lineEnd))
  }
  return `${HASH_PREFIX}${params.toString()}`
}

export function decodeHostFileHash(href?: string): HostFileTarget | null {
  if (!href || !href.startsWith(HASH_PREFIX)) return null
  const params = new URLSearchParams(href.slice(HASH_PREFIX.length))
  const path = params.get('p')
  if (!path) return null
  const s = Number(params.get('s'))
  const e = Number(params.get('e'))
  return {
    path,
    ...(Number.isFinite(s) && s > 0 ? { lineStart: s } : {}),
    ...(Number.isFinite(e) && e > 0 ? { lineEnd: e } : {}),
  }
}

export function formatLineRange(lineStart?: number, lineEnd?: number): string {
  if (!lineStart || lineStart <= 0) return ''
  if (lineEnd && lineEnd > lineStart) return `L${lineStart}–${lineEnd}`
  return `L${lineStart}`
}

// `/abs/path` or `~/path`, optionally `:12`, `:12-20`, `:12:5` or `#L12-L20`
const INLINE_PATH =
  /^((?:~|\/)\/?[^\s`'"<>|*?:#]*[^\s`'"<>|*?:#/.,;])(?::(\d+)(?:[-:](\d+))?|#L(\d+)(?:-L?(\d+))?)?$/

/**
 * Parse inline code that is exactly one absolute (`/…`) or home (`~/…`)
 * file path — how agents usually cite files — into a host file target.
 * To keep route-like `/api/v1/sessions` plain, a `/…` path must have a dot
 * in its last segment or sit under a home directory (`/home/`, `/Users/`,
 * `/root/`); `~/path` always qualifies. A path with an ellipsis (`…`, `...`)
 * is a placeholder and stays plain. `:12:5` is line:column (column dropped).
 */
export function parseInlinePath(raw: string): HostFileTarget | null {
  const text = raw.trim()
  if (text.length > 1024 || text.includes('\0')) return null
  const m = INLINE_PATH.exec(text)
  if (!m) return null
  const path = m[1]
  const home = path.startsWith('~/')
  if (!home && !path.startsWith('/')) return null
  const segments = path.split('/').filter(Boolean)
  if (segments.length < 2) return null
  // `~/…`, `/a/.../b.md`: a placeholder in prose, not a real file
  if (path.includes('…') || path.includes('...')) return null
  const base = segments[segments.length - 1]
  const underHome = /^\/(?:home|Users|root)\//.test(path)
  if (!home && !underHome && !/\.[A-Za-z0-9]+$/.test(base)) return null
  let lineStart: number | undefined
  let lineEnd: number | undefined
  if (m[2]) {
    lineStart = Number(m[2])
    // `:12:5` names a column, `:12-20` a range
    if (m[3] && text.includes(`:${m[2]}-`)) lineEnd = Number(m[3])
  } else if (m[4]) {
    lineStart = Number(m[4])
    if (m[5]) lineEnd = Number(m[5])
  }
  return {
    path,
    ...(lineStart && lineStart > 0 ? { lineStart } : {}),
    ...(lineEnd && lineEnd > 0 ? { lineEnd } : {}),
  }
}

type HastNode = {
  type?: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Array<HastNode>
}

/** inline `code` holding only a file path → a `#wd-file:` link with that text */
function inlinePathLink(node: HastNode): HastNode | null {
  if (node.type !== 'element' || node.tagName !== 'code') return null
  const kids = node.children ?? []
  if (kids.length !== 1 || kids[0].type !== 'text') return null
  const text = kids[0].value ?? ''
  const target = parseInlinePath(text)
  if (!target) return null
  return {
    type: 'element',
    tagName: 'a',
    properties: { href: encodeHostFileHash(target) },
    children: [{ type: 'text', value: text.trim() }],
  }
}

function walkHast(node: HastNode, inPre = false, inLink = false) {
  if (
    node.type === 'element' &&
    node.tagName === 'a' &&
    typeof node.properties?.href === 'string'
  ) {
    const target = parseHostFileHref(node.properties.href)
    if (target) {
      node.properties.href = encodeHostFileHash(target)
    }
  }
  if (!Array.isArray(node.children)) return
  const pre = inPre || (node.type === 'element' && node.tagName === 'pre')
  const link = inLink || (node.type === 'element' && node.tagName === 'a')
  node.children.forEach((child, i) => {
    const swapped = pre || link ? null : inlinePathLink(child)
    if (swapped) {
      node.children![i] = swapped
      return
    }
    walkHast(child, pre, link)
  })
}

/**
 * Rehype plugin: rewrite valid `file://` hrefs — and inline code that is
 * just an absolute / `~/` file path (`parseInlinePath`) — to `#wd-file:...`
 * before sanitize + harden run, so `ChatMarkdown`'s `a` renderer can turn
 * them into clickable host-file buttons while keeping `javascript:` /
 * `data:` blocked. Fenced code and code already inside a link stay as-is.
 */
export function rehypeHostFileLinks() {
  return (tree: HastNode) => {
    walkHast(tree)
  }
}

/** Extract H2 / H3 Markdown headings (skipping fenced code blocks) for TOC. */
export type MarkdownHeading = { level: 2 | 3; text: string; index: number }

export function extractMarkdownHeadings(
  markdown: string,
): Array<MarkdownHeading> {
  const headings: Array<MarkdownHeading> = []
  let inFence = false
  let index = 0
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trim()
    if (/^(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^(#{2,3})\s+(.+?)\s*#*$/.exec(line)
    if (!m) continue
    const level = m[1].length as 2 | 3
    // strip basic inline markdown syntax for clean TOC labels
    const text = m[2]
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`*_~]/g, '')
      .trim()
    if (text) {
      headings.push({ level, text, index: index++ })
    }
  }
  return headings
}
