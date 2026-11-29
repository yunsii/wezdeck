import { useEffect, useRef } from 'react'

import { readDraft } from './use-draft'

export type InputCounts = {
  direct_chars: number
  pasted_chars: number
  composition_chars: number
  other_chars: number
  pasted_images: number
  selected_images: number
}

const EMPTY = (): InputCounts => ({
  direct_chars: 0,
  pasted_chars: 0,
  composition_chars: 0,
  other_chars: 0,
  pasted_images: 0,
  selected_images: 0,
})
const storageKey = (draftKey: string) => `wezdeck.input-metrics.${draftKey}`
const length = (text: string) => Array.from(text).length

function readCounts(key: string): InputCounts {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(storageKey(key)) ?? 'null',
    )
    if (!saved || typeof saved !== 'object') return EMPTY()
    const values = saved as Record<string, unknown>
    const counts = EMPTY()
    for (const field of Object.keys(counts) as Array<keyof InputCounts>) {
      const value = values[field]
      if (typeof value === 'number' && Number.isInteger(value) && value >= 0)
        counts[field] = Math.min(value, 100_000)
    }
    return counts
  } catch {
    return EMPTY()
  }
}

export function classifyInput(
  inputType: string,
  data: string | null,
  previous: string,
  next: string,
  composing: boolean,
): Partial<InputCounts> {
  if (composing || inputType === 'insertCompositionText') return {}
  if (!inputType.startsWith('insert')) return {}
  const chars = data
    ? length(data)
    : Math.max(0, length(next) - length(previous))
  if (!chars) return {}
  if (inputType === 'insertText') return { direct_chars: chars }
  if (inputType.startsWith('insertFromPaste')) return { pasted_chars: chars }
  if (inputType === 'insertFromComposition') return { composition_chars: chars }
  return { other_chars: chars }
}

export function useInputProvenance(draftKey: string) {
  const counts = useRef<InputCounts>(EMPTY())
  const lastText = useRef('')
  const composing = useRef(false)
  const suppressCommit = useRef('')
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flush = () => {
    if (persistTimer.current !== null) {
      clearTimeout(persistTimer.current)
      persistTimer.current = null
    }
    try {
      if (Object.values(counts.current).some((value) => value > 0))
        localStorage.setItem(
          storageKey(draftKey),
          JSON.stringify(counts.current),
        )
      else localStorage.removeItem(storageKey(draftKey))
    } catch {
      // Storage unavailable: keep counts for this mounted composer.
    }
  }
  useEffect(() => {
    counts.current = readCounts(draftKey)
    lastText.current = readDraft(draftKey)
    composing.current = false
    suppressCommit.current = ''
    const onPageHide = () => flush()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      if (persistTimer.current !== null) flush()
    }
  }, [draftKey])

  const persist = () => {
    if (persistTimer.current !== null) clearTimeout(persistTimer.current)
    persistTimer.current = setTimeout(flush, 250)
  }
  const add = (change: Partial<InputCounts>) => {
    if (!Object.keys(change).length) return
    for (const [key, value] of Object.entries(change) as Array<
      [keyof InputCounts, number]
    >) {
      counts.current[key] += value
    }
    persist()
  }
  const recordChange = (
    next: string,
    inputType: string,
    data: string | null,
    isComposing: boolean,
  ) => {
    const previous = lastText.current
    lastText.current = next
    if (
      suppressCommit.current &&
      (inputType === 'insertText' || inputType === 'insertFromComposition') &&
      data === suppressCommit.current
    ) {
      suppressCommit.current = ''
      return
    }
    if (inputType !== 'insertCompositionText') suppressCommit.current = ''
    add(
      classifyInput(
        inputType,
        data,
        previous,
        next,
        composing.current || isComposing,
      ),
    )
  }
  const compositionStart = () => {
    composing.current = true
  }
  const compositionEnd = (data: string) => {
    composing.current = false
    if (!data) return
    add({ composition_chars: length(data) })
    suppressCommit.current = data
  }
  const addImages = (source: 'paste' | 'file', count: number) => {
    if (count > 0)
      add(
        source === 'paste'
          ? { pasted_images: count }
          : { selected_images: count },
      )
  }
  const take = () => {
    const previous = { ...counts.current }
    counts.current = EMPTY()
    lastText.current = ''
    if (persistTimer.current !== null) {
      clearTimeout(persistTimer.current)
      persistTimer.current = null
    }
    try {
      localStorage.removeItem(storageKey(draftKey))
    } catch {
      // Storage unavailable.
    }
    return previous
  }
  const restore = (previous: InputCounts) => {
    add(previous)
  }
  const clear = () => {
    return take()
  }
  const setBaseline = (text: string) => {
    lastText.current = text
  }
  return {
    recordChange,
    compositionStart,
    compositionEnd,
    addImages,
    take,
    restore,
    clear,
    setBaseline,
  }
}
