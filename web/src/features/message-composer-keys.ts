import { useState } from 'react'
import type { KeyboardEvent } from 'react'

import { trace } from '#/lib/client-trace'
import { useEnterMode } from '#/lib/enter-pref'
import { useIsWide, useMediaQuery } from '#/lib/use-media'
import {
  isHardwareOnlyKey,
  isSoftKeyboardOpen,
  resolveEnterKeyHint,
  shouldEnterSend,
} from './composer-enter'
import { tokenKey } from './composer-tokens'
import type { RichDraft } from './message-composer'

export function useComposerKeys({
  draft,
  expanded,
  onExtraKeyDown,
  onRecallLatest,
  onCollapse,
  onSend,
}: {
  draft: RichDraft
  expanded: boolean
  onExtraKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean
  onRecallLatest?: () => void
  onCollapse: () => void
  onSend: () => void
}) {
  const coarsePrimary = useMediaQuery(
    '(hover: none) and (pointer: coarse)',
    false,
  )
  const anyFinePointer = useMediaQuery(
    '(any-pointer: fine), (any-hover: hover)',
    true,
  )
  const wide = useIsWide()
  const [enterMode] = useEnterMode()
  const [sawHardwareKey, setSawHardwareKey] = useState(false)
  const enterKeyHint = resolveEnterKeyHint({
    mode: enterMode,
    coarsePrimary,
    anyFinePointer,
    wide,
    sawHardwareKey,
  })
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (expanded && (event.nativeEvent.isComposing || event.keyCode === 229))
      return
    if (!sawHardwareKey && isHardwareOnlyKey(event)) setSawHardwareKey(true)
    if (onExtraKeyDown?.(event)) return
    if (tokenKey(event, draft.setText)) return
    if (
      event.key === 'ArrowUp' &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.nativeEvent.isComposing &&
      !draft.text &&
      draft.images.length === 0 &&
      onRecallLatest
    ) {
      event.preventDefault()
      onRecallLatest()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      if (expanded) onCollapse()
      else event.currentTarget.blur()
      return
    }
    if (event.key !== 'Enter') return
    const softKeyboardOpen = isSoftKeyboardOpen()
    const hardwareKey = sawHardwareKey || isHardwareOnlyKey(event)
    const sendOnEnter = expanded
      ? (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
      : shouldEnterSend({
          mode: enterMode,
          coarsePrimary,
          anyFinePointer,
          wide,
          sawHardwareKey: hardwareKey,
          softKeyboardOpen,
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          isComposing: event.nativeEvent.isComposing,
          keyCode: event.keyCode,
        })
    trace('composer-enter', {
      send: sendOnEnter,
      mode: enterMode,
      coarse: coarsePrimary,
      anyFine: anyFinePointer,
      wide,
      softKb: softKeyboardOpen,
      hwKey: hardwareKey,
      code: event.code,
      shift: event.shiftKey,
      ctrl: event.ctrlKey || event.metaKey,
      composing: event.nativeEvent.isComposing,
    })
    if (!sendOnEnter) return
    event.preventDefault()
    onSend()
  }
  return {
    wide,
    enterKeyHint: expanded ? ('enter' as const) : enterKeyHint,
    onKeyDown,
  }
}
