import { useLingui } from '@lingui/react/macro'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { useEffect, useRef } from 'react'
import { Toaster, toast } from 'sonner'
import { GLOBAL_TOAST, watchToastPlacement } from '#/lib/page-toasts'

import {
  UPDATED_KEY,
  UPDATED_REASON_KEY,
  applyPwaTouchPolicy,
  buildId,
  registerServiceWorker,
  reloadToUpdate,
  useUpdateAvailable,
} from '#/lib/pwa'
import { useTheme } from '#/lib/theme-provider'

/** top only (a string sets every side): under the page's top bar
 * (page-toasts.ts placeToasts), else the safe area, plus a gap */
const TOAST_TOP = 'calc(var(--toast-top, var(--overlay-top, 0px)) + 12px)'

/** Registers the service worker once and shows the sticky "new version" toast. */
export function PwaBoot() {
  const { t } = useLingui()
  const { mode } = useTheme()
  const update = useUpdateAvailable()
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => registerServiceWorker(), [])
  useEffect(() => {
    if (layer.current) return watchToastPlacement(layer.current)
  }, [])
  useEffect(applyPwaTouchPolicy, [])
  // a release reloaded this page onto the new build (host-diag.ts): say so
  // here, where the new version is what you see — and why (`--reason`)
  useEffect(() => {
    let from: string | null = null
    let reason: string | null = null
    try {
      from = sessionStorage.getItem(UPDATED_KEY)
      reason = sessionStorage.getItem(UPDATED_REASON_KEY)
      sessionStorage.removeItem(UPDATED_KEY)
      sessionStorage.removeItem(UPDATED_REASON_KEY)
    } catch {
      return
    }
    if (from && from !== buildId)
      toast(t`Updated to the new version`, {
        id: 'updated',
        className: GLOBAL_TOAST,
        duration: 4000,
        description: reason || undefined,
      })
  }, [t])
  useEffect(() => {
    if (!update) return
    toast(t`New version available`, {
      id: 'new-version',
      className: GLOBAL_TOAST,
      duration: Infinity,
      description: update.reason || undefined,
      action: {
        label: t`Reload`,
        onClick: () => reloadToUpdate(update.reason),
      },
    })
  }, [update, t])
  return (
    // its own transition layer that never moves with a page (styles/motion.css)
    <div
      ref={layer}
      data-deck
      className="toast-layer pointer-events-none fixed inset-0 z-[70]"
    >
      <Toaster
        position="top-center"
        // under the page's top bar (--toast-top, page-toasts.ts) so a toast
        // never covers a title or its back button
        offset={{ top: TOAST_TOP }}
        mobileOffset={{ top: TOAST_TOP }}
        theme={mode === 'system' ? 'system' : mode}
        icons={{
          error: <NoticeIcon tone="error" />,
          warning: <NoticeIcon tone="warning" />,
          success: <NoticeIcon tone="success" />,
          info: <NoticeIcon tone="info" />,
        }}
        toastOptions={{
          unstyled: true,
          classNames: {
            toast: 'deck-toast',
            title: 'deck-toast-title',
            description: 'deck-toast-description',
            actionButton: 'deck-toast-action',
            icon: 'deck-toast-icon',
          },
        }}
      />
    </div>
  )
}
