import type { listScroller } from './client-trace'

export function listScrollPosition(split: ReturnType<typeof listScroller>) {
  if (split?.vp) return { source: 'split-list' as const, top: split.vp.top }
  if (split) return { source: 'none' as const, top: null }
  const page = document.querySelector<HTMLElement>(
    '.vt-page[data-scroll-owner="console"]',
  )
  return page
    ? { source: 'page' as const, top: Math.round(page.scrollTop) }
    : { source: 'none' as const, top: null }
}
