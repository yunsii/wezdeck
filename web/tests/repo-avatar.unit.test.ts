import { describe, expect, it } from 'vitest'

import {
  repoAvatarLines,
  repoAvatarStyle,
  repoColor,
} from '#/features/repo-avatar'

describe('repoAvatarLines', () => {
  it('cuts a name into two short lines like Feishu', () => {
    expect(repoAvatarLines('On-call')).toEqual(['On-c', 'all'])
    expect(repoAvatarLines('Template 2.0')).toEqual(['Temp', 'late'])
    expect(repoAvatarLines('apisix a')).toEqual(['apis', 'ix a'])
    expect(repoAvatarLines('fe1')).toEqual(['fe1', ''])
    // CJK: two a line
    expect(repoAvatarLines('视频合集')).toEqual(['视频', '合集'])
    expect(repoAvatarLines('调试验收组')).toEqual(['调试', '验收'])
  })
})

describe('repo colour and style', () => {
  it('is fixed by the name, so every device paints it alike', () => {
    expect(repoColor('wezdeck')).toBe(repoColor('wezdeck'))
    expect(repoAvatarStyle('fe1')).toBe(repoAvatarStyle('fe1'))
    expect(['filled', 'outlined']).toContain(repoAvatarStyle('x'))
  })
})
