// covers: web/src/lib/theme-debug.ts
import { describe, expect, it } from 'vitest'
import { themeDebugDeclarations } from '#/lib/theme-debug'

describe('theme debug colors', () => {
  it('allows surface, navigation, chat and control colors and an empty reset', () => {
    expect(
      themeDebugDeclarations({
        '--brand-deck': '#15171f',
        '--brand-muted': '#a6afbd',
        '--status-running-ink': '#7cc4ff',
        '--on-waiting': '#06121b',
        '--agent-claude': '#e08a6c',
        '--segment-thumb': '#3a4250',
        '--glass-tint': '#282b3c',
        '--list-row-accent': '#9da7ff',
        '--message-user-bg': '#182730',
        '--toast-bg': '#222830',
        '--entry-button-edge': '#3b4654',
      }),
    ).toBe(
      '--brand-deck: #15171f; --brand-muted: #a6afbd; --status-running-ink: #7cc4ff; --on-waiting: #06121b; --agent-claude: #e08a6c; --segment-thumb: #3a4250; --glass-tint: #282b3c; --list-row-accent: #9da7ff; --message-user-bg: #182730; --toast-bg: #222830; --entry-button-edge: #3b4654',
    )
    expect(themeDebugDeclarations({})).toBe('')
  })

  it('rejects the whole palette if any key or value is invalid', () => {
    expect(themeDebugDeclarations(undefined)).toBeNull()
    expect(themeDebugDeclarations([])).toBeNull()
    expect(
      themeDebugDeclarations({ '--brand-soft': 'rgba(0, 0, 0, 0.2)' }),
    ).toBeNull()
    expect(themeDebugDeclarations({ '--glass-blur': '#182730' })).toBeNull()
    expect(
      themeDebugDeclarations({
        '--message-user-bg': '#182730',
        '--toast-bg': 'url(https://example.com)',
      }),
    ).toBeNull()
  })
})
