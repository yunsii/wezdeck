// Session composer keys outside the text box itself (session-composer.tsx
// handles Enter / Shift+Enter inside it).
import { useEffect } from 'react'

/**
 * The "new" chord: Alt+N (by physical key, so macOS Option+N's dead key does
 * not matter), or Ctrl/⌘+N where the browser lets the page have it — a plain
 * Chrome tab keeps Ctrl+N for a new window, which is why Alt+N leads. Works
 * with the caret in the composer. On a session page it starts /new in the
 * agent, elsewhere it opens 新会话.
 */
export function isNewKey(event: KeyboardEvent) {
  if (event.code !== 'KeyN' || event.shiftKey) return false
  const alt = event.altKey && !event.ctrlKey && !event.metaKey
  const ctrl = (event.ctrlKey || event.metaKey) && !event.altKey
  return alt || ctrl
}

/**
 * Space anywhere on the session page puts the caret in the composer (the
 * page is for talking to the agent; Space scrolling it was never wanted).
 * Not while typing, nor on a control Space already presses (button,
 * checkbox), nor with a sheet or dialog open. A link is not such a control:
 * Space on a focused session row would otherwise page-scroll the list.
 */
export function useSpaceToFocus() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== ' ' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return
      const target = event.target as HTMLElement | null
      if (
        target?.closest(
          'input, textarea, select, button, summary, [role=button], [role=checkbox], [role=switch], [role=option], [role=tab], [role=menuitem], [contenteditable="true"]',
        ) ||
        document.querySelector('[role=dialog], [role=alertdialog]')
      )
        return
      const box = document.getElementById('session-composer')
      if (!(box instanceof HTMLTextAreaElement) || box.disabled) return
      event.preventDefault()
      box.focus()
      // caret at the end of a kept draft, not before it
      box.setSelectionRange(box.value.length, box.value.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
