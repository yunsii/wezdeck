import { describe, expect, it } from 'vitest'
import { jumpedRows } from '../src/features/session-row-moves'

describe('jumpedRows', () => {
  it('a row sorted to the top is the one that jumped', () => {
    expect(jumpedRows(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'])).toEqual([
      'd',
    ])
  })
  it('a row sinking to the bottom is the one that jumped', () => {
    expect(jumpedRows(['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'])).toEqual([
      'a',
    ])
  })
  it('rows arriving or leaving are no jump', () => {
    expect(jumpedRows(['a', 'b', 'c'], ['x', 'a', 'c'])).toEqual([])
    expect(jumpedRows([], ['a', 'b'])).toEqual([])
  })
  it('the same order is no jump', () => {
    expect(jumpedRows(['a', 'b'], ['a', 'b'])).toEqual([])
  })
  it('two rows swapping: one of them moves', () => {
    expect(jumpedRows(['a', 'b'], ['b', 'a'])).toHaveLength(1)
  })
  it('the focused row never jumps (a new key drops focus)', () => {
    expect(jumpedRows(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'], 'd')).toEqual(
      [],
    )
  })
})
