// Whether this device may write: none → (enable) → pending → (host runs
// install-remote-relay.sh --approve <id>) → approved. A browser on the host
// itself is approved at once: it writes through the local entry. The host is the
// source of truth; asking it again is how the phone learns about approval.
// A register that got no answer from the host (link still connecting, a
// timeout) is `unconfirmed`, not a verdict: it is retried on its own when
// the link comes up, the page returns to the front and every 10 s. Before
// 2026-12-05 it stayed 等待批准 until 重新检查 was tapped, and meanwhile
// every write — seen-acks included, silently — was held back.
import Bowser from 'bowser'
import { useEffect, useSyncExternalStore } from 'react'

import { trace } from '#/lib/client-trace'
import { createDeviceKey, loadDeviceKey } from '#/lib/device-key'
import { describeError, isPairingGateError } from '#/lib/remote-auth'
import { remoteLink } from '#/lib/remote-link'
import { clearPairingInvite, readPairingInvite } from '#/lib/remote-pairing'
import { hasLocalWrite } from '#/lib/runtime-client'

export type DeviceWriteState = 'checking' | 'none' | 'pending' | 'approved'

type DeviceState = {
  state: DeviceWriteState
  id?: string
  error?: string
  /** the last register got no answer from the host: retry, not a verdict */
  unconfirmed?: boolean
}

let state: DeviceState = { state: 'checking' }
const listeners = new Set<() => void>()
const set = (next: DeviceState) => {
  if (state.state !== next.state)
    trace('device-state', { from: state.state, to: next.state })
  state = next
  listeners.forEach((listener) => listener())
}

let asking: Promise<void> | undefined

/** one register at a time: a retry tick during a slow one waits for it */
function ask(create: boolean): Promise<void> {
  if (asking && !create) return asking
  asking = askHost(create).finally(() => {
    asking = undefined
  })
  return asking
}

async function askHost(create: boolean) {
  // on this computer the local entry takes writes: nothing to pair or approve
  if (await hasLocalWrite().catch(() => false)) {
    set({ state: 'approved', id: 'local' })
    return
  }
  try {
    const key = create ? await createDeviceKey() : await loadDeviceKey()
    if (!key) {
      set({ state: 'none' })
      return
    }
    const info = await clientInfo()
    const name =
      [info.browser, info.os, info.model].filter(Boolean).join(' · ') ||
      'browser'
    const invite = readPairingInvite()
    const result = (await remoteLink.rpc('device.register', {
      public_key: key.publicRaw,
      name,
      info,
      ...(invite ? { invite } : {}),
    })) as { state: 'pending' | 'approved' }
    if (result.state === 'approved') clearPairingInvite()
    set({ state: result.state, id: key.id })
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error)
    const message = describeError(rawMessage)
    trace('device-register-error', { message: rawMessage.slice(0, 160) })
    const key = await loadDeviceKey()
    if (isPairingGateError(error)) {
      clearPairingInvite()
      set({
        state: 'none',
        id: key?.id,
        error: message,
      })
      return
    }
    set({
      state: key ? 'pending' : 'none',
      id: key?.id,
      error: message,
      unconfirmed: Boolean(key),
    })
  }
}

/** ask the host where this device stands (the page's first check) */
export const checkDevice = () => ask(false)

/** the current answer, outside React */
export const deviceSnapshot = () => state

/** retry a register the host never answered; true when one was sent */
export function retryUnconfirmed(reason: string): boolean {
  if (state.state === 'approved' || !state.unconfirmed) return false
  trace('device-register-retry', { reason })
  void ask(false)
  return true
}

type HintBrand = { brand: string; version: string }
type HintNavigator = Navigator & {
  userAgentData?: {
    platform: string
    mobile: boolean
    getHighEntropyValues: (hints: Array<string>) => Promise<{
      platformVersion?: string
      model?: string
      fullVersionList?: Array<HintBrand>
    }>
  }
}

/**
 * What this browser is, for the host's device list (`install-remote-relay.sh
 * --devices`): the first "(...)" of the UA alone named a Chrome phone "Linux"
 * (Chrome freezes it to "Linux; Android 10; K") and a Firefox one
 * "Android 16", so a device to revoke could not be told apart. Chromium
 * gives client hints (real brand, major version, OS version, model);
 * Firefox / Safari don't, so their UA is parsed.
 */
export async function clientInfo() {
  const nav = navigator as HintNavigator
  const ua = navigator.userAgent
  let browser = ''
  let os = ''
  let model = ''
  const hints = nav.userAgentData
  if (hints) {
    try {
      const high = await hints.getHighEntropyValues([
        'platformVersion',
        'model',
        'fullVersionList',
      ])
      const brand =
        high.fullVersionList?.find(
          (b) => !/not.?a.?brand|chromium/i.test(b.brand),
        ) ?? high.fullVersionList?.find((b) => /chromium/i.test(b.brand))
      if (brand) browser = `${brand.brand} ${brand.version.split('.')[0]}`
      const major = high.platformVersion?.split('.')[0]
      os = [hints.platform, major && major !== '0' ? major : '']
        .filter(Boolean)
        .join(' ')
      model = high.model ?? ''
    } catch {
      // hints refused: fall back to the UA below
    }
  }
  const fallback = uaFallback(ua)
  browser ||= fallback.browser
  os ||= fallback.os
  return {
    browser,
    os,
    model,
    mobile: hints?.mobile ?? fallback.mobile,
    standalone: matchMedia('(display-mode: standalone)').matches,
    language: navigator.language,
    screen: `${screen.width}×${screen.height}`,
    ua: ua.slice(0, 300),
  }
}

/**
 * browser + OS from the UA string, for browsers without client hints
 * (Firefox, Safari): bowser (MIT, maintained) instead of hand-rolled regexes
 * — ua-parser-js 2.x is AGPL. Major versions only; Windows by its marketing
 * name (NT 10.0 → 10).
 */
export function uaFallback(ua: string) {
  const r = Bowser.parse(ua)
  const major = (v?: string) => v?.split('.')[0] ?? ''
  const browser = [r.browser.name, major(r.browser.version)]
    .filter(Boolean)
    .join(' ')
  const os = [r.os.name, r.os.versionName ?? major(r.os.version)]
    .filter(Boolean)
    .join(' ')
  return { browser, os, mobile: r.platform.type === 'mobile' }
}

let started = false

const isLinkUp = () => {
  const mode = remoteLink.snapshot().mode
  return mode === 'websocket' || mode === 'webrtc'
}

export function useDeviceState() {
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
    () => state,
  )
  useEffect(() => {
    if (started) return
    started = true
    void checkDevice()
  }, [])
  // A page that asked while the local entry was down (it restarts on a
  // runtime sync) took the remote path and showed 这台设备还没获批 on the
  // host itself until reloaded (2026-11-25): while not approved, look for
  // the local entry again — every 10 s and when the page comes back to the front.
  const approved = snapshot.state === 'approved'
  useEffect(() => {
    if (approved) return
    const recheck = (reason: string) => {
      void hasLocalWrite()
        .then((local) => {
          if (local && state.state !== 'approved')
            set({ state: 'approved', id: 'local' })
          else if (!local) retryUnconfirmed(reason)
        })
        .catch(() => {})
    }
    const timer = setInterval(() => recheck('interval'), 10_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') recheck('visible')
    }
    // the link coming up is the likeliest moment a failed register succeeds
    let linkUp = isLinkUp()
    const unsubscribe = remoteLink.subscribe(() => {
      const up = isLinkUp()
      if (up && !linkUp) retryUnconfirmed('link-up')
      linkUp = up
    })
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [approved])
  return {
    ...snapshot,
    enable: () => ask(true),
    refresh: () => ask(false),
  }
}
