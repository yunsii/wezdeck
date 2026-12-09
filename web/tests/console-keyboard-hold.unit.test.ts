import { describe, expect, it } from 'vitest'

import { keyboardHoldStep } from '#/features/console-keyboard-hold'
import type { KeyboardHoldState } from '#/features/console-keyboard-hold'

const run = (
  start: KeyboardHoldState,
  steps: Array<{ height: number; editing?: boolean; width?: number }>,
) => {
  let state = start
  return steps.map((step, i) => {
    const next = keyboardHoldStep(state, {
      height: step.height,
      width: step.width ?? state.width,
      editing: step.editing ?? true,
      now: i * 30,
    })
    state = next.state
    return next.action
  })
}

describe('keyboard bounce hold', () => {
  it('absorbs the 367 → 431 → 714 → 650 → 367 IME rebuild seen on the phone', () => {
    const actions = run({ base: 367, width: 347, held: null }, [
      { height: 431 },
      { height: 714 },
      { height: 650 },
      { height: 367 },
    ])
    expect(actions.map((a) => a.kind)).toEqual([
      'hold',
      'hold',
      'hold',
      'absorbed',
    ])
    expect(actions[0]).toMatchObject({ bottom: 64, started: true })
    expect(actions[1]).toMatchObject({ bottom: 347, started: false })
    expect(actions[3]).toMatchObject({ from: 367, peak: 714, to: 367 })
  })

  it('follows a keyboard that opens, or closes after a blur, at once', () => {
    expect(
      run({ base: 714, width: 347, held: null }, [{ height: 431 }]),
    ).toEqual([{ kind: 'none' }])
    expect(
      run({ base: 431, width: 347, held: null }, [
        { height: 714, editing: false },
      ]),
    ).toEqual([{ kind: 'none' }])
  })

  it('leaves wide layouts and rotations alone', () => {
    expect(
      run({ base: 600, width: 1024, held: null }, [{ height: 900 }]),
    ).toEqual([{ kind: 'none' }])
    const actions = run({ base: 431, width: 347, held: null }, [
      { height: 714 },
      { height: 300, width: 714 },
    ])
    expect(actions[1]).toMatchObject({ kind: 'release', why: 'width' })
  })
})
