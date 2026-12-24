// Bare URLs in agent replies: where one ends next to Chinese text, and the
// short text shown for it. GFM ends a bare URL only at a space, so in
// `（https://…/pulls/1821）吗？` the link ran on through `）吗？` and opened a
// page that does not exist.
import { cjk } from '@streamdown/cjk'

type Node = {
  type: string
  value?: string
  url?: string
  children?: Array<Node>
}

const text = (value: string): Array<Node> =>
  value ? [{ type: 'text', value }] : []

const isBareLink = (node: Node) =>
  node.type === 'link' &&
  node.children?.length === 1 &&
  node.children[0].type === 'text' &&
  node.children[0].value === node.url

/**
 * `**https://…**，` — the URL swallows the closing `**` before the parser can
 * pair it, so both markers are left as literal text. Any pair the parser saw
 * is already a `strong` node; what still surrounds a bare link was swallowed.
 */
function restoreStrong(parent: Node) {
  const kids = parent.children
  if (!kids) return
  for (let at = 0; at < kids.length; at++) {
    const link = kids[at]
    if (!isBareLink(link)) {
      restoreStrong(link)
      continue
    }
    const tail = /\*+$/.exec(link.url ?? '')?.[0]
    if (tail) {
      const url = link.url!.slice(0, -tail.length)
      link.url = url
      link.children = text(url)
      const next = kids[at + 1]
      if (at + 1 < kids.length && next.type === 'text')
        next.value = tail + (next.value ?? '')
      else kids.splice(at + 1, 0, ...text(tail))
    }
    let open = at - 1
    while (open >= 0 && !/\*\*(?=\S|$)/.test(kids[open].value ?? '')) open--
    let close = at + 1
    while (close < kids.length && !/(?:^|\S)\*\*/.test(kids[close].value ?? ''))
      close++
    if (open < 0 || close === kids.length) continue
    const before = kids[open]
    const after = kids[close]
    if (before.type !== 'text' || after.type !== 'text') continue
    const start = before.value!.lastIndexOf('**')
    const end = after.value!.indexOf('**')
    const strong: Node = {
      type: 'strong',
      children: [
        ...text(before.value!.slice(start + 2)),
        ...kids.slice(open + 1, close),
        ...text(after.value!.slice(0, end)),
      ],
    }
    const head = text(before.value!.slice(0, start))
    kids.splice(
      open,
      close - open + 1,
      ...head,
      strong,
      ...text(after.value!.slice(end + 2)),
    )
    at = open + head.length
  }
}

/** Streamdown's CJK plugin (URLs end at Chinese punctuation), then the above */
export const cjkPlugin: typeof cjk = {
  ...cjk,
  remarkPluginsAfter: [
    ...cjk.remarkPluginsAfter,
    () => (tree: unknown) => restoreStrong(tree as Node),
  ],
}

export const sameUrl = (a: string, b: string) =>
  URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href

/** a URL up to this long is shown whole, without its scheme */
const WHOLE = 40
const LAST_SEGMENT = 24

const decode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The short text for a bare URL: `coco-forge #1821` for a CNB / GitHub pull
 * request or issue, else the address without its scheme, a long one cut to
 * `host/…/last-segment`. The host always stays in view for those.
 */
export function shortUrl(raw: string): string | null {
  if (!/^https?:\/\//i.test(raw) || !URL.canParse(raw)) return null
  const url = new URL(raw)
  const path = url.pathname.replace(/\/+$/, '')
  const extra = url.search || url.hash
  const item =
    url.host === 'cnb.cool'
      ? /\/([^/]+)\/-\/(?:pulls|issues)\/(\d+)$/.exec(path)
      : url.host === 'github.com'
        ? /^\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)$/.exec(path)
        : null
  if (item && !extra) return `${decode(item[1])} #${item[2]}`
  const whole = url.host + decode(path + extra)
  if (whole.length <= WHOLE) return whole
  const segments = path.split('/').filter(Boolean)
  const last = decode(segments.at(-1) ?? '')
  const name =
    last.length > LAST_SEGMENT ? `${last.slice(0, LAST_SEGMENT)}…` : last
  return (
    [
      url.host,
      ...(segments.length > 1 ? ['…'] : []),
      ...(name ? [name] : []),
    ].join('/') + (extra ? `${extra[0]}…` : '')
  )
}
