import { describe, expect, it } from 'vitest'

import { sessionRelayCommand } from '#/features/session-relay-command'

describe('session relay command', () => {
  it('targets the host distro through the repo CLI without a transient pane ID', () => {
    expect(
      sessionRelayCommand(
        '11111111-2222-4333-8444-555555555555',
        'Ubuntu-24.04',
      ),
    ).toBe(
      `wsl.exe -d Ubuntu-24.04 --exec bash -lc 'source "$HOME/.config/shell-env.d/wezdeck-env.env" && exec wezdeck session relay 11111111-2222-4333-8444-555555555555'`,
    )
  })

  it('falls back to the default distro instead of guessing a name', () => {
    expect(sessionRelayCommand('abc')).toBe(
      `wsl.exe --exec bash -lc 'source "$HOME/.config/shell-env.d/wezdeck-env.env" && exec wezdeck session relay abc'`,
    )
    expect(sessionRelayCommand('abc', "x'; rm")).toBe(
      sessionRelayCommand('abc'),
    )
  })

  it('rejects IDs that could escape the shell argument', () => {
    expect(sessionRelayCommand("abc'; echo unsafe")).toBeNull()
  })
})
