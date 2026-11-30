import { describe, expect, it } from 'vitest'

import { sessionRelayCommand } from '#/features/session-relay-command'

describe('session relay command', () => {
  it('starts WSL through the repo CLI without a transient pane ID', () => {
    expect(sessionRelayCommand('11111111-2222-4333-8444-555555555555')).toBe(
      `wsl.exe -d Ubuntu --exec bash -lc 'source "$HOME/.config/shell-env.d/wezdeck-env.env" && exec wezdeck session relay 11111111-2222-4333-8444-555555555555'`,
    )
  })

  it('rejects IDs that could escape the shell argument', () => {
    expect(sessionRelayCommand("abc'; echo unsafe")).toBeNull()
  })
})
