// The whole box of a text field is its hit area (docs/web-ux.md "Fields"):
// a field drawn as a box around a bare input — the composer, the new
// session prompt, the tag editor's chips + input — marks that box
// `data-text-field`; a tap anywhere in it that lands on no control of its
// own focuses the field's input, caret at the end. Only the input itself
// used to take a tap, so its padding, the room beside the chips or under a
// short prompt did nothing (2026-12-04).
//
// The press picks the input; mousedown keeps the focus where it is (no blur and refocus flash when
// the input already has it); click focuses — a user gesture, so a phone
// raises its keyboard. Traced as `field` `action=box-focus`.
import { trace } from './client-trace'

const CONTROL =
  'input, textarea, select, button, a[href], label, [contenteditable], [role=button], [role=radio], [role=checkbox], [role=option], [tabindex]:not([tabindex="-1"])'

/** the box's own empty room was hit: its input, if it takes focus */
function boxInput(target: EventTarget | null) {
  if (!(target instanceof Element)) return null
  const box = target.closest<HTMLElement>('[data-text-field]')
  if (!box) return null
  const control = target.closest(CONTROL)
  if (control && box.contains(control) && control !== box) return null
  const input = box.matches('input, textarea')
    ? null
    : box.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type=hidden]):not([type=file]), textarea',
      )
  if (!input || input.disabled || input.readOnly) return null
  return input
}

let installed = false

export function installFieldBoxFocus() {
  if (typeof document === 'undefined' || installed) return
  installed = true
  // the press decides: a swipeable sheet captures the pointer on press, so
  // the click that follows targets the sheet, not the box
  let pressed: {
    input: HTMLInputElement | HTMLTextAreaElement
    at: number
  } | null = null
  document.addEventListener(
    'pointerdown',
    (event) => {
      const input = event.button === 0 ? boxInput(event.target) : null
      pressed = input ? { input, at: event.timeStamp } : null
    },
    true,
  )
  document.addEventListener('mousedown', (event) => {
    if (pressed && document.activeElement === pressed.input)
      event.preventDefault()
  })
  document.addEventListener('click', (event) => {
    const press = pressed
    pressed = null
    const input =
      press && event.timeStamp - press.at < 1000
        ? press.input
        : boxInput(event.target)
    if (!input || !input.isConnected || document.activeElement === input) return
    input.focus()
    const end = input.value.length
    try {
      input.setSelectionRange(end, end)
    } catch {
      // some input types (email, number) have no selection
    }
    trace('field', { action: 'box-focus', tag: input.tagName.toLowerCase() })
  })
}
