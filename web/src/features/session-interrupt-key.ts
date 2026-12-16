import { useEffect } from 'react'

import { trace } from '#/lib/client-trace'

type InterruptKeyOptions = {
  running: boolean
  keysDisabled: boolean
  agent?: string
  runningKind?: string
  interruptPending?: boolean
  completionOpen: boolean
  dismissCompletion: () => void
  suggestionOpen: boolean
  dismissSuggestion: () => void
  onInterrupt: () => void
}

export function skipReason(event: KeyboardEvent, options: InterruptKeyOptions) {
  if (options.interruptPending) return 'interrupt-pending'
  if (options.runningKind === 'background') return 'background-only'
  if (!options.running) return 'not-running'
  if (options.keysDisabled) return 'write-disabled'
  if (event.defaultPrevented) return 'prevented'
  if (event.repeat) return 'repeat'
  if (event.isComposing) return 'composing'
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
    return 'modifier'
  if (document.querySelector('[role=dialog], [role=alertdialog]'))
    return 'dialog'
  // Esc first puts out a lit copy block or a run of copied items
  // (chat-copy.tsx); this listener runs in the capture phase, before the
  // block's own handler could mark the key as taken
  if (document.querySelector('.copyable-block-active, .copyable-block-ranged'))
    return 'copy-selection'
  if (document.querySelector('[data-composer-expanded]'))
    return 'expanded-editor'
  const target = event.target
  // Esc folds the open task there first (session-spawn-card.tsx)
  if (
    target instanceof HTMLElement &&
    target.closest('[data-testid=spawn-proposal]')
  )
    return 'split-proposal'
  if (
    target instanceof HTMLElement &&
    target.closest('input, textarea, select, [contenteditable="true"]') &&
    target.id !== 'session-composer'
  )
    return 'other-input'
  return ''
}

export function useSessionInterruptKey(options: InterruptKeyOptions) {
  const {
    running,
    keysDisabled,
    agent,
    runningKind,
    interruptPending,
    completionOpen,
    dismissCompletion,
    suggestionOpen,
    dismissSuggestion,
    onInterrupt,
  } = options
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' &&
        event.key !== 'Esc' &&
        event.code !== 'Escape'
      )
        return
      const reason = skipReason(event, options)
      if (reason) {
        trace('session-controls', {
          action: 'interrupt',
          via: 'keyboard',
          outcome: 'skipped',
          reason,
          agent,
        })
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (completionOpen) dismissCompletion()
      if (suggestionOpen) dismissSuggestion()
      trace('session-controls', {
        action: 'interrupt',
        via: 'keyboard',
        outcome: 'requested',
        agent,
        picker: completionOpen
          ? 'completion'
          : suggestionOpen
            ? 'suggestion'
            : 'none',
      })
      onInterrupt()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [
    running,
    keysDisabled,
    agent,
    runningKind,
    interruptPending,
    completionOpen,
    dismissCompletion,
    suggestionOpen,
    dismissSuggestion,
    onInterrupt,
  ])
}
