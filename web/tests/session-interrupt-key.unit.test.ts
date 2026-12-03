import { afterEach, describe, expect, it, vi } from 'vitest'

import { skipReason } from '#/features/session-interrupt-key'

const options = {
  running: true,
  keysDisabled: false,
  completionOpen: false,
  dismissCompletion: () => {},
  suggestionOpen: false,
  dismissSuggestion: () => {},
  onInterrupt: () => {},
}
const escape = { key: 'Escape', defaultPrevented: false } as KeyboardEvent

// the interrupt key listens in the capture phase, so a lit copy block cannot
// claim Esc with preventDefault: the key checks the page for one instead
describe('Esc interrupt and the copy selection', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('lets Esc put out a lit block or a run before it interrupts', () => {
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector.includes('.copyable-block-ranged') ? {} : null,
    })
    expect(skipReason(escape, options)).toBe('copy-selection')
  })

  it('interrupts when nothing is lit', () => {
    vi.stubGlobal('document', { querySelector: () => null })
    vi.stubGlobal('HTMLElement', class {})
    expect(skipReason(escape, options)).toBe('')
  })
})
