import { useEffect } from 'react'
import type { RefObject } from 'react'

import { trace } from '#/lib/client-trace'

// Android IMEs sometimes rebuild their window mid-typing: the keyboard drops
// for 70–155 ms and comes back while the field keeps focus (phone snapshots
// since 2026-11-23: 431 → 714 → 650 → 367 px, no page event before it). With
// interactive-widget=resizes-content the fixed shell followed every step and
// the whole page jumped. Keep the shell's bottom edge where it was while an
// editable field still has focus; a keyboard that really went away (Back key
// with focus kept, voice panel) shows the taller layout after HOLD_MS.
export const KEYBOARD_HOLD_MS = 250

export type KeyboardHoldState = {
  base: number
  width: number
  held: { since: number; peak: number } | null
}

export type KeyboardHoldAction =
  | { kind: 'none' }
  | { kind: 'hold'; bottom: number; started: boolean }
  | { kind: 'absorbed'; ms: number; from: number; peak: number; to: number }
  | { kind: 'release'; why: 'width'; ms: number; from: number; peak: number }

export function keyboardHoldStep(
  state: KeyboardHoldState,
  input: { height: number; width: number; editing: boolean; now: number },
): { state: KeyboardHoldState; action: KeyboardHoldAction } {
  const { height, width, editing, now } = input
  const { base, held } = state
  if (width !== state.width) {
    const next = { base: height, width, held: null }
    return held
      ? {
          state: next,
          action: {
            kind: 'release',
            why: 'width',
            ms: Math.round(now - held.since),
            from: base,
            peak: held.peak,
          },
        }
      : { state: next, action: { kind: 'none' } }
  }
  if (held) {
    if (height <= base)
      return {
        state: { base: height, width, held: null },
        action: {
          kind: 'absorbed',
          ms: Math.round(now - held.since),
          from: base,
          peak: Math.max(held.peak, height),
          to: height,
        },
      }
    return {
      state: {
        base,
        width,
        held: { since: held.since, peak: Math.max(held.peak, height) },
      },
      action: { kind: 'hold', bottom: height - base, started: false },
    }
  }
  if (height > base && editing && width < 768)
    return {
      state: { base, width, held: { since: now, peak: height } },
      action: { kind: 'hold', bottom: height - base, started: true },
    }
  return {
    state: { base: height, width, held: null },
    action: { kind: 'none' },
  }
}

function editingField() {
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true
  return (
    el instanceof HTMLInputElement &&
    !/^(button|checkbox|radio|range|color|file|submit|reset|image)$/.test(
      el.type,
    )
  )
}

type FieldSignal = { t: number; k: string; d?: string }
const SIGNAL_WINDOW_MS = 1500

/** What touched the focused field just before the keyboard dropped: IME
 * input events vs page writes (attribute changes on the field or an
 * ancestor, a value no input event produced). Tells "IME rebuilt itself"
 * from "the page restarted the IME" on the next bounce. */
function watchFieldSignals() {
  const signals: FieldSignal[] = []
  let lastInputValue: string | null = null
  const push = (k: string, d?: string) => {
    signals.push({ t: Math.round(performance.now()), k, d })
    if (signals.length > 40) signals.shift()
  }
  const onInput = (event: Event) => {
    const e = event as InputEvent
    const target = e.target
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    )
      lastInputValue = target.value
    push('input', `${e.inputType}${e.isComposing ? ' ime' : ''}`)
  }
  const onKey = (event: KeyboardEvent) =>
    push(
      'key',
      String(
        event.keyCode === 229 ? 229 : event.key.length > 1 ? event.key : 'char',
      ),
    )
  const onComposition = (event: CompositionEvent) => push(event.type)
  const onFocus = () => {
    const el = document.activeElement
    lastInputValue =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? el.value
        : null
  }
  const mutations = new MutationObserver((records) => {
    const active = document.activeElement
    if (!active || active === document.body) return
    for (const record of records) {
      const target = record.target
      if (!(target instanceof Element) || !target.contains(active)) continue
      if (record.attributeName === 'style' && target !== active) continue
      push(
        'attr',
        `${target === active ? 'field' : target.tagName.toLowerCase()}.${record.attributeName}`,
      )
    }
  })
  mutations.observe(document.body, { attributes: true, subtree: true })
  document.addEventListener('input', onInput, true)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('compositionstart', onComposition, true)
  document.addEventListener('compositionend', onComposition, true)
  document.addEventListener('focusin', onFocus, true)
  return {
    recent() {
      const now = performance.now()
      const el = document.activeElement
      const value =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.value
          : null
      return {
        // a value no input event produced = written by the page
        scriptValue:
          value !== null && lastInputValue !== null && value !== lastInputValue,
        signals: signals
          .filter((s) => now - s.t <= SIGNAL_WINDOW_MS)
          .map(
            (s) => `${Math.round(s.t - now)}ms ${s.k}${s.d ? ` ${s.d}` : ''}`,
          ),
      }
    },
    stop() {
      mutations.disconnect()
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('compositionstart', onComposition, true)
      document.removeEventListener('compositionend', onComposition, true)
      document.removeEventListener('focusin', onFocus, true)
    },
  }
}

export function useKeyboardBounceHold(shell: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const node = shell.current
    if (!node) return
    const field = watchFieldSignals()
    let state: KeyboardHoldState = {
      base: window.innerHeight,
      width: window.innerWidth,
      held: null,
    }
    let timer = 0
    const unhold = () => {
      window.clearTimeout(timer)
      node.style.removeProperty('bottom')
    }
    const release = (why: 'timeout' | 'blur') => {
      const held = state.held
      if (!held) return
      unhold()
      trace('keyboard-hold', {
        outcome: 'released',
        why,
        ms: Math.round(performance.now() - held.since),
        fromPx: state.base,
        peakPx: held.peak,
        toPx: window.innerHeight,
      })
      state = { base: window.innerHeight, width: window.innerWidth, held: null }
    }
    const onResize = () => {
      const step = keyboardHoldStep(state, {
        height: window.innerHeight,
        width: window.innerWidth,
        editing: editingField(),
        now: performance.now(),
      })
      state = step.state
      const action = step.action
      if (action.kind === 'hold') {
        node.style.bottom = `${action.bottom}px`
        if (action.started) {
          timer = window.setTimeout(() => release('timeout'), KEYBOARD_HOLD_MS)
          trace('keyboard-hold', {
            outcome: 'started',
            fromPx: state.base,
            toPx: window.innerHeight,
            el: (document.activeElement as HTMLElement | null)?.tagName,
            ...field.recent(),
          })
        }
      } else if (action.kind === 'absorbed' || action.kind === 'release') {
        unhold()
        trace('keyboard-hold', {
          outcome: action.kind === 'absorbed' ? 'absorbed' : 'released',
          why: action.kind === 'release' ? action.why : undefined,
          ms: action.ms,
          fromPx: action.from,
          peakPx: action.peak,
          toPx: window.innerHeight,
        })
      }
    }
    const onFocusOut = () => {
      // focus moving to another field keeps the keyboard; only a real blur
      // (no editable focused once the event settles) ends the hold
      queueMicrotask(() => {
        if (!editingField()) release('blur')
      })
    }
    window.addEventListener('resize', onResize)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      window.removeEventListener('resize', onResize)
      document.removeEventListener('focusout', onFocusOut)
      field.stop()
      unhold()
    }
  }, [shell])
}
