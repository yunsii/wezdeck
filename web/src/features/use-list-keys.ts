import { useEffect } from 'react'

import { nextInCycle } from './session-order'

/**
 * j / k through a split list (wide), like 会话 and 工单: off while typing or
 * with a dialog open; the row `[<attr>="<id>"]` scrolls into view.
 */
export function useListKeys(
  ids: Array<string>,
  current: string,
  onGo: (id: string) => void,
  attr = 'data-entry',
) {
  const key = ids.join('\n')
  useEffect(() => {
    if (!key) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        (event.key !== 'j' && event.key !== 'k') ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[role="dialog"]')
      )
        return
      const next = nextInCycle(
        key.split('\n'),
        current,
        event.key === 'j' ? 1 : -1,
      )
      if (!next) return
      event.preventDefault()
      onGo(next)
      document
        .querySelector(`[${attr}="${CSS.escape(next)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [key, current, onGo, attr])
}
