// covers: web/src/features/host-quick-controls.tsx
import { describe, expect, it } from 'vitest'

import { warpReason } from '../src/features/host-quick-controls'

// docs/web-ux.md §6: the host's raw words never become the row's status
describe('warpReason', () => {
  it('stays quiet when the reason only restates the switch', () => {
    for (const raw of ['', ' ', 'Settings Changed', 'Manual Disconnection'])
      expect(warpReason(raw)).toBe('quiet')
  })
  it('names a reason it knows', () => {
    expect(warpReason('No Network')).toBe('no-network')
  })
  it('keeps an unknown one for the technical line', () => {
    expect(warpReason('Something New')).toBe('unknown')
  })
})
