// covers: web/src/lib/theme-debug.ts
import { describe, expect, it } from 'vitest'
import { themeDebugDeclarations } from '#/lib/theme-debug'

describe('theme debug colors', () => {
  it('allows chat, notification and button colors, and an empty reset', () => {
    expect(
      themeDebugDeclarations({
        '--message-user-bg': '#182730',
        '--toast-bg': '#222830',
        '--entry-button-edge': '#3b4654',
      }),
    ).toBe(
      '--message-user-bg: #182730; --toast-bg: #222830; --entry-button-edge: #3b4654',
    )
    expect(themeDebugDeclarations({})).toBe('')
  })

  it('rejects the whole palette if any key or value is invalid', () => {
    expect(themeDebugDeclarations(undefined)).toBeNull()
    expect(themeDebugDeclarations([])).toBeNull()
    expect(themeDebugDeclarations({ '--brand-deck': '#182730' })).toBeNull()
    expect(
      themeDebugDeclarations({
        '--message-user-bg': '#182730',
        '--toast-bg': 'url(https://example.com)',
      }),
    ).toBeNull()
  })
})
