// PWA client side: service-worker registration, "new version" check,
// update notifications without automatic reload, and install entry.
// Same shape as forge / fe1 (docs/web-pwa.md).
import { useSyncExternalStore } from 'react'

import { trace } from '#/lib/client-trace'

type InstallPrompt = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export const UPDATED_KEY = 'wezdeck.updated-from'
/** Why the host asked for an update (`--reason`); shown after the new page loads. */
export const UPDATED_REASON_KEY = 'wezdeck.updated-reason'

let deferred: InstallPrompt | null = null
let update: { buildId: string; reason?: string } | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// beforeinstallprompt can fire before React mounts: listen at module load.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferred = event as InstallPrompt
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    emit()
  })
}

const standalone = () =>
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true
export function applyPwaTouchPolicy() {
  const mode = matchMedia('(display-mode: standalone)')
  const root = document.documentElement
  const sync = () => root.toggleAttribute('data-pwa-standalone', standalone())
  sync()
  mode.addEventListener('change', sync)
  return () => {
    mode.removeEventListener('change', sync)
    root.removeAttribute('data-pwa-standalone')
  }
}

// iPadOS reports a Mac UA; touch points tell them apart.
const ios = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const inApp = () => /MicroMessenger|Lark|Feishu/i.test(navigator.userAgent)

export type InstallState =
  'installed' | 'prompt' | 'ios' | 'in-app' | 'unavailable'

function installState(): InstallState {
  if (standalone()) return 'installed'
  if (inApp()) return 'in-app'
  if (deferred) return 'prompt'
  return ios() ? 'ios' : 'unavailable'
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, installState, () => 'unavailable')
}

export async function promptInstall() {
  const event = deferred
  if (!event) return
  deferred = null
  emit()
  await event.prompt()
}

export function useUpdateAvailable() {
  return useSyncExternalStore(
    subscribe,
    () => update,
    () => null,
  )
}

export const buildId = __BUILD_ID__

/** Reload onto the newly deployed build while announcing the reason once loaded. */
export function reloadToUpdate(reason = '') {
  try {
    sessionStorage.setItem(UPDATED_KEY, buildId)
    if (reason) sessionStorage.setItem(UPDATED_REASON_KEY, reason)
    else sessionStorage.removeItem(UPDATED_REASON_KEY)
  } catch {
    // storage blocked: the reload still happens, just unannounced
  }
  trace('host-reload', { reason, mode: 'safe-update' })
  location.reload()
}

/** Compare the deployed build with ours; "new" once the new worker has the code. */
export async function checkForUpdate(
  reason?: string,
): Promise<'latest' | 'offline' | 'new'> {
  let latest: { buildId?: string }
  try {
    latest = (await (
      await fetch('/build.json', { cache: 'no-store' })
    ).json()) as typeof latest
  } catch {
    return 'offline'
  }
  if (!latest.buildId || latest.buildId === __BUILD_ID__) return 'latest'
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register(`/sw.js?v=${latest.buildId}`)
    } catch {
      // private mode: the reload still fetches from the network
    }
  }
  update = {
    buildId: latest.buildId,
    reason: reason || update?.reason,
  }
  emit()
  return 'new'
}

/** Called when the host announces a new build (`diag --notify-update`). */
export async function notifyUpdateAvailable(reason = '') {
  return checkForUpdate(reason)
}

/** Production only: dev HMR and a caching worker fight each other. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  navigator.serviceWorker
    .register(`/sw.js?v=${__BUILD_ID__}`)
    .catch(() => undefined)
  // Installed apps stay open for days: check when brought back (<= 10 min).
  let last = Date.now()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < 600_000)
      return
    last = Date.now()
    void checkForUpdate()
  })
  // A chunk from a build that is gone: reload once per build.
  window.addEventListener('vite:preloadError', () => {
    const key = `wezdeck.reloaded.${__BUILD_ID__}`
    try {
      if (sessionStorage.getItem(key)) return
      sessionStorage.setItem(key, '1')
    } catch {
      return
    }
    location.reload()
  })
}
