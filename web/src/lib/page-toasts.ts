// Toasts belong to the page they were shown on (docs/web-ux.md
// "Notifications"; Telegram's bulletins hang on their screen): leaving it —
// a push, back, another tab, a hash page on the phone — clears them at once,
// with no exit animation, before the view transition captures the old page.
// One floating over every page read as "it showed here, and on the other
// page too, and back there it is still, then gone" (2026-12-04).
//
// Two kinds stay, by class (sonner puts a toast's `className` on its item):
//   GLOBAL  about the app, not a page (新版本, 已更新): kept everywhere
//   CARRY   announces the navigation it comes with (已归档 → the list, 已切到
//           新会话): survives that one navigation, then is a page toast of
//           the page it landed on
// Traced as `toast` `action=page-clear` (`cleared`, `kept`).
import type { AnyRouter } from '@tanstack/react-router'
import { toast } from 'sonner'

import { trace } from './client-trace'

export const GLOBAL_TOAST = 'deck-toast-global'
export const CARRY_TOAST = 'deck-toast-carry'
/** toast options of a carry toast */
export const carryToast = { className: CARRY_TOAST }

/** carry toasts that already rode a navigation */
const carried = new Set<string | number>()

/** leaving a page: dismiss its toasts (exported for the unit test) */
export function clearPageToasts(to: string) {
  const layer =
    typeof document === 'undefined'
      ? null
      : document.querySelector<HTMLElement>('.toast-layer')
  let cleared = 0
  let kept = 0
  for (const item of toast.getToasts()) {
    const name = 'className' in item ? (item.className ?? '') : ''
    if (name.includes(GLOBAL_TOAST)) {
      kept++
      continue
    }
    if (name.includes(CARRY_TOAST) && !carried.has(item.id)) {
      carried.add(item.id)
      kept++
      continue
    }
    carried.delete(item.id)
    toast.dismiss(item.id)
    cleared++
  }
  if (!cleared) return
  // the dismissed ones leave at once: no exit slide over the next page
  if (layer) {
    layer.dataset.pageLeaving = ''
    setTimeout(() => delete layer.dataset.pageLeaving, 600)
  }
  trace('toast', { action: 'page-clear', cleared, kept, to })
}

/**
 * Where toasts drop in: under the page's own top bar — every bar that heads
 * a page carries `data-top-bar` (PageBar, StickyBar, the session and ticket
 * headers) — so a toast never covers a title or its back button; the
 * screen's top (safe area) on a page without one. Measured when a toast
 * mounts (before it paints) and when a navigation lands: the bars move with
 * the global banner without resizing.
 */
export function placeToasts() {
  if (typeof document === 'undefined') return
  const limit = window.innerHeight / 2
  let bottom = 0
  for (const bar of document.querySelectorAll<HTMLElement>('[data-top-bar]')) {
    const box = bar.getBoundingClientRect()
    if (box.height > 0 && box.top < limit && box.bottom > bottom)
      bottom = box.bottom
  }
  const root = document.documentElement
  const next = bottom ? `${Math.round(bottom)}px` : ''
  if (root.style.getPropertyValue('--toast-top') === next) return
  if (next) root.style.setProperty('--toast-top', next)
  else root.style.removeProperty('--toast-top')
}

/** place each toast as it mounts (pwa-boot's toast layer) */
export function watchToastPlacement(layer: HTMLElement) {
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.addedNodes.length)) placeToasts()
  })
  observer.observe(layer, { childList: true, subtree: true })
  return () => observer.disconnect()
}

/** clear page toasts whenever the page changes (path or hash) */
export function installPageToasts(router: AnyRouter) {
  if (typeof window === 'undefined') return
  router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation }) => {
    if (!fromLocation) return
    if (
      fromLocation.pathname === toLocation.pathname &&
      fromLocation.hash === toLocation.hash
    )
      return
    clearPageToasts(toLocation.pathname)
  })
  // a carried toast moves under the new page's bar
  router.subscribe('onResolved', () => {
    if (toast.getToasts().length) requestAnimationFrame(placeToasts)
  })
}
