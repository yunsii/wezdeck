import { useEffect, useRef } from 'react'

import { trace } from '#/lib/client-trace'

const RETURN_WINDOW_MS = 800

export function foregroundShellHeight({
  inner,
  visual,
  width,
  elapsed,
}: {
  inner: number
  visual: number
  width: number
  elapsed: number
}): number | null {
  const gap = visual - inner
  return width < 768 && elapsed <= RETURN_WINDOW_MS && gap >= 4 && gap <= 96
    ? Math.round(visual)
    : null
}

export function useForegroundViewportHold() {
  const shell = useRef<HTMLElement>(null)
  useEffect(() => {
    const node = shell.current
    if (!node) return
    let resumedAt = -Infinity
    let timer = 0
    let heldAt: number | null = null
    let maxGap = 0
    const release = (outcome: 'settled' | 'timeout' | 'hidden') => {
      if (heldAt === null) return
      node.style.removeProperty('height')
      trace('viewport-return-hold', {
        outcome,
        gapPx: maxGap,
        ms: Math.round(performance.now() - heldAt),
      })
      heldAt = null
      maxGap = 0
    }
    const check = () => {
      if (document.visibilityState !== 'visible') return
      const visual = window.visualViewport?.height ?? window.innerHeight
      const gap = Math.round(visual - window.innerHeight)
      const height = foregroundShellHeight({
        inner: window.innerHeight,
        visual,
        width: window.innerWidth,
        elapsed: performance.now() - resumedAt,
      })
      if (height === null) {
        release('settled')
        return
      }
      if (heldAt === null) {
        heldAt = performance.now()
        trace('viewport-return-hold', { outcome: 'started', gapPx: gap })
      }
      maxGap = Math.max(maxGap, gap)
      node.style.height = `${height}px`
    }
    const onVisible = () => {
      window.clearTimeout(timer)
      if (document.visibilityState !== 'visible') {
        resumedAt = -Infinity
        release('hidden')
        return
      }
      resumedAt = performance.now()
      check()
      timer = window.setTimeout(() => {
        resumedAt = -Infinity
        release('timeout')
      }, RETURN_WINDOW_MS)
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('resize', check)
    window.visualViewport?.addEventListener('resize', check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('resize', check)
      window.visualViewport?.removeEventListener('resize', check)
      release('hidden')
    }
  }, [shell])
  return shell
}
