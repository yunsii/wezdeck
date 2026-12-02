// Back closes the top overlay (docs/web-pwa.md "Back"): every open layer —
// a Sheet, the image viewer, the full-width editor — owns one history entry
// on the same URL, so the system back (Android gesture, mouse back, Alt+←)
// closes it instead of leaving the page under it. The entry carries the
// chain of open layer ids (`__wdLayers`), so nested sheets close one at a
// time and a multi-step back closes several.
//
//   open    → router push, same href, chain + id (resetScroll off; the path
//             does not change, so no view transition either)
//   back    → popstate: every open layer missing from the chain closes, or
//             steps back once (a sheet's onBack) and pushes itself again
//   closed another way (×, Esc, backdrop, code) → its trailing entries are
//             popped in one history.go(-n)
//   left behind (a link inside the sheet pushed a page over it) → landing
//             on that dead entry later skips it backwards
//
// Through the router, not raw pushState: the router's __TSR_index must keep
// matching the real position, or go-to-tab's "back to the first entry" lands
// one short. The router writes window.history a microtask late, so the
// chain is read from its location (current at once), and a pending write is
// flushed before history.go. keepTabsFirst skips entries with a chain. Traced as
// `back-layer` (open / close / step / skip, source history | ui, depth).
import type { AnyRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'

import { trace } from './client-trace'

export const LAYERS_KEY = '__wdLayers'

type Layer = {
  /** back pressed: true = stepped (stays open), false = closed */
  onHistoryBack: () => boolean
}

let router: AnyRouter | null = null
const open = new Map<string, Layer>()
let pendingGo = 0
let queued: Array<string> = []
let reconcileQueued = false

export function layerChain(state: unknown): Array<string> {
  const chain = (state as Record<string, unknown> | null)?.[LAYERS_KEY]
  return Array.isArray(chain) ? (chain as Array<string>) : []
}

function push(id: string) {
  if (!router) return
  if (pendingGo > 0) {
    queued.push(id)
    return
  }
  const chain = [...layerChain(router.history.location.state), id]
  void router.navigate({
    href: router.history.location.href,
    state: (prev: Record<string, unknown>) => ({
      ...prev,
      [LAYERS_KEY]: chain,
    }),
    resetScroll: false,
    hashScrollIntoView: false,
  } as never)
}

/** pop trailing entries whose layers are gone */
function popClosed(source: 'history' | 'ui', state: unknown) {
  if (!router) return
  const chain = layerChain(state)
  let n = 0
  for (let i = chain.length - 1; i >= 0 && !open.has(chain[i]); i--) n++
  if (n === 0) return
  pendingGo++
  trace('back-layer', { action: 'skip', source, entries: n })
  router.history.flush()
  window.history.go(-n)
}

function onPopState() {
  if (pendingGo > 0) pendingGo--
  const chain = layerChain(window.history.state)
  for (const [id, layer] of [...open].reverse()) {
    if (chain.includes(id)) continue
    const stepped = layer.onHistoryBack()
    trace('back-layer', {
      action: stepped ? 'step' : 'close',
      source: 'history',
      depth: open.size,
    })
    if (stepped) queued.push(id)
    else open.delete(id)
  }
  popClosed('history', window.history.state)
  if (pendingGo === 0) flushSoon()
}

/** re-push stepped layers once React committed the step: one that the step
 * closed after all (a picker whose back is its close) is gone by then */
function flushSoon() {
  setTimeout(() => {
    if (pendingGo > 0) return
    const ids = queued.filter((id) => open.has(id))
    queued = []
    for (const id of ids) push(id)
  }, 0)
}

/** once, from getRouter (client only) */
export function installBackLayers(next: AnyRouter) {
  if (typeof window === 'undefined' || router) return
  router = next
  window.addEventListener('popstate', onPopState)
}

let seq = 0

/**
 * While `active`, the system back calls `onBack` when given (a nested step;
 * the layer stays) or else `onClose`. Closing by any other means drops the
 * history entry it pushed.
 */
export function useBackLayer(
  active: boolean,
  onClose: () => void,
  onBack?: () => void,
) {
  const handlers = useRef({ onClose, onBack })
  handlers.current = { onClose, onBack }
  useEffect(() => {
    if (!active || !router) return
    const id = `l${Date.now().toString(36)}${(seq++).toString(36)}`
    open.set(id, {
      onHistoryBack: () => {
        const { onBack: step, onClose: close } = handlers.current
        if (step) {
          step()
          return true
        }
        close()
        return false
      },
    })
    push(id)
    trace('back-layer', { action: 'open', depth: open.size })
    return () => {
      if (!open.delete(id)) return // already closed by back
      queued = queued.filter((queuedId) => queuedId !== id)
      trace('back-layer', { action: 'close', source: 'ui', depth: open.size })
      // after this commit: a link that closed the sheet has pushed its page
      // by then, and a sheet opened in the same commit has pushed itself
      if (reconcileQueued) return
      reconcileQueued = true
      queueMicrotask(() => {
        reconcileQueued = false
        if (pendingGo === 0 && router)
          popClosed('ui', router.history.location.state)
      })
    }
  }, [active])
}
