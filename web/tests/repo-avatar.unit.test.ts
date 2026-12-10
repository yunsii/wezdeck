import { describe, expect, it } from 'vitest'

import {
  repoAvatarFontSize,
  repoAvatarLines,
  repoAvatarStyle,
  repoColor,
} from '#/features/repo-avatar'

describe('repoAvatarLines', () => {
  it('breaks a name at its words, two lines, every letter of them', () => {
    // a word a line (2026-12-10: coco-forge lost "ge" to a 4-letter cut)
    expect(repoAvatarLines('coco-forge')).toEqual(['coco', 'forge'])
    expect(repoAvatarLines('On-call')).toEqual(['On', 'call'])
    expect(repoAvatarLines('rime-config')).toEqual(['rime', 'config'])
    expect(repoAvatarLines('wezterm-config')).toEqual(['wezterm', 'config'])
    expect(repoAvatarLines('apisix a')).toEqual(['apisix', 'a'])
    expect(repoAvatarLines('cnb_plugins')).toEqual(['cnb', 'plugins'])
    expect(repoAvatarLines('myRepo')).toEqual(['my', 'Repo'])
    // the rest of a long name shares the second line, up to 7 letters
    expect(repoAvatarLines('js-lingui-x')).toEqual(['js', 'lingui'])
    // one word: whole when it fits, else halved
    expect(repoAvatarLines('fe1')).toEqual(['fe1', ''])
    expect(repoAvatarLines('yunsii')).toEqual(['yunsii', ''])
    expect(repoAvatarLines('Template 2.0')).toEqual(['Temp', 'late'])
    expect(repoAvatarLines('tailwindcss-plugin')).toEqual(['tailwi', 'ndcss'])
    // CJK: two a line
    expect(repoAvatarLines('视频合集')).toEqual(['视频', '合集'])
    expect(repoAvatarLines('调试验收组')).toEqual(['调试', '验收'])
  })

  it('shrinks the type so the longest line fits the circle', () => {
    expect(repoAvatarFontSize(['coco', 'forge'], 48)).toBe(11)
    expect(repoAvatarFontSize(['wezterm', 'config'], 48)).toBeLessThan(11)
    expect(
      repoAvatarFontSize(['wezterm', 'config'], 40),
    ).toBeGreaterThanOrEqual(8)
    // a line's width: letters × 0.58 em stays inside 82 % of the circle
    for (const size of [40, 48, 64]) {
      const px = repoAvatarFontSize(['wezterm', ''], size)
      expect(7 * 0.58 * px).toBeLessThanOrEqual(size * 0.82 + 0.5)
    }
  })
})

describe('repo colour and style', () => {
  it('is fixed by the name, so every device paints it alike', () => {
    expect(repoColor('wezdeck')).toBe(repoColor('wezdeck'))
    expect(repoAvatarStyle('fe1')).toBe(repoAvatarStyle('fe1'))
    expect(['filled', 'outlined']).toContain(repoAvatarStyle('x'))
  })
})
