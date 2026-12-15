import { expect, it } from 'vitest'

import { matchRepos } from '../src/features/skill-complete'

const targets = [
  { key: 'wezdeck', aliases: ['wezdeck', 'wezterm-config'] },
  { key: 'ai-video-collection', aliases: ['avc', 'pollo'] },
  { key: 'apps', aliases: ['pollocloud-apps'] },
]

it('finds a repo by its alias and inserts the canonical key', () => {
  const [first] = matchRepos(targets, 'pollo')
  expect(first.insert).toBe('@ai-video-collection')
  expect(first.kind).toBe('repo')
  expect(first.description).toBe('avc · pollo')
})

it('ranks a prefix before a substring hit', () => {
  // wezdeck comes first in the config, but only holds "config" inside an alias
  expect(
    matchRepos([...targets, { key: 'config-sync' }], 'config').map(
      (item) => item.name,
    ),
  ).toEqual(['config-sync', 'wezdeck'])
})

it('is case-insensitive, lists every repo for a bare @, and drops the key from its aliases', () => {
  expect(matchRepos(targets, 'AVC')[0].name).toBe('ai-video-collection')
  expect(matchRepos(targets, '')).toHaveLength(3)
  expect(matchRepos(targets, 'wez')[0].description).toBe('wezterm-config')
  expect(matchRepos(undefined, 'x')).toEqual([])
})
