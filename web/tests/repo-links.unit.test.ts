import { describe, expect, it } from 'vitest'

import {
  compactUrl,
  filterRepoLinks,
  groupRepoLinks,
  isSafeExternalUrl,
} from '#/features/repo-links-model'
import type { RepoLink } from '#/features/repo-links-model'
import { chatPlace } from '#/features/session-chats'
import { capacityWarning, repoLinksTargetOf } from '#/features/repo-links-open'
import type { SessionCard } from '#/features/console-sessions'

const LINKS: Array<RepoLink> = [
  {
    type: 'local',
    source: 'settings:links.resources',
    url: 'https://wezdeck.yuns.love/console/sessions',
    title: 'Web Console',
    description: 'Remote session deck',
  },
  {
    type: 'detected',
    source: 'detected:github',
    url: 'https://github.com/yunsii/wezterm-config',
    title: 'GitHub Repository',
  },
  {
    type: 'remote-shared',
    source: 'csv:#shared-links',
    url: 'https://docs.example.com/runbook/',
    title: 'Runbook',
  },
  {
    type: 'local',
    source: 'bad',
    url: 'javascript:alert(1)',
    title: 'Unsafe',
  },
  {
    type: 'custom',
    source: 'plugin',
    url: 'http://127.0.0.1:3000/',
    title: 'Local Preview',
  },
]

describe('repo-links-model', () => {
  it('allows only http(s) URLs with a host', () => {
    expect(isSafeExternalUrl('https://github.com/yunsii/wezterm-config')).toBe(
      true,
    )
    expect(isSafeExternalUrl('http://localhost:3000')).toBe(true)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeExternalUrl('not-a-url')).toBe(false)
  })

  it('filters out unsafe URLs and matches title, URL, source and type', () => {
    expect(filterRepoLinks(LINKS, '')).toHaveLength(4)
    expect(filterRepoLinks(LINKS, 'github').map((l) => l.title)).toEqual([
      'GitHub Repository',
    ])
    expect(filterRepoLinks(LINKS, 'runbook').map((l) => l.title)).toEqual([
      'Runbook',
    ])
    expect(filterRepoLinks(LINKS, 'settings:').map((l) => l.title)).toEqual([
      'Web Console',
    ])
    expect(filterRepoLinks(LINKS, 'session deck').map((l) => l.title)).toEqual([
      'Web Console',
    ])
    expect(filterRepoLinks(LINKS, 'unsafe')).toEqual([])
  })

  it('groups links in detected → local → remote-project → remote-shared → other order', () => {
    const safe = filterRepoLinks(LINKS, '')
    const groups = groupRepoLinks(safe)
    expect(groups.map((g) => g.type)).toEqual([
      'detected',
      'local',
      'remote-shared',
      'other',
    ])
    expect(groups[0].items[0].title).toBe('GitHub Repository')
  })

  it('compacts URLs cleanly for display', () => {
    expect(compactUrl('https://github.com/yunsii/wezterm-config/')).toBe(
      'github.com/yunsii/wezterm-config',
    )
    expect(compactUrl('http://localhost:3000///')).toBe('localhost:3000')
  })
})

describe('repoLinksTargetOf', () => {
  const row = {
    repo: 'wezterm-config',
    repo_label: 'wezdeck',
    repo_root: '/r/wezdeck',
    cwd: '/r/wezdeck/sub',
  } as SessionCard

  it('names the repository by its alias and attaches only its own capacity', () => {
    const capacity = { count: 54, limit: 64, level: 'warn' as const }
    expect(repoLinksTargetOf(row, { '/r/wezdeck': capacity })).toEqual({
      label: 'wezdeck',
      repo: '/r/wezdeck',
      cwd: undefined,
      capacity,
    })
    expect(repoLinksTargetOf(row, { '/r/other': capacity }).capacity).toBe(
      undefined,
    )
  })

  it('falls back to the cwd outside a repository', () => {
    const loose = { cwd: '/tmp/scratch' } as SessionCard
    expect(
      repoLinksTargetOf(loose, { '': { count: 1, limit: 1, level: 'full' } }),
    ).toEqual({
      label: 'scratch',
      repo: undefined,
      cwd: '/tmp/scratch',
      capacity: undefined,
    })
  })
})

describe('capacityWarning', () => {
  const rows = [
    { repo: 'a', repo_root: '/r/a', cwd: '/r/a' },
    { repo: 'b', repo_root: '/r/b', cwd: '/r/b' },
  ] as Array<SessionCard>

  it('is null with nothing near the limit', () => {
    expect(capacityWarning(rows, undefined)).toBe(null)
    expect(capacityWarning(rows, {})).toBe(null)
  })

  it('picks a full repository over one nearly full', () => {
    const got = capacityWarning(rows, {
      '/r/a': { count: 60, limit: 64, level: 'warn' },
      '/r/b': { count: 20, limit: 20, level: 'full' },
    })
    expect(got?.target.label).toBe('b')
    expect(got?.capacity.level).toBe('full')
  })

  it('names a repository with no session by its folder', () => {
    const got = capacityWarning([], {
      '/r/gone': { count: 9, limit: 10, level: 'warn' },
    })
    expect(got?.target).toEqual({
      label: 'gone',
      repo: '/r/gone',
      capacity: { count: 9, limit: 10, level: 'warn' },
    })
  })
})

describe('chatPlace', () => {
  const chat = (key: string, root = '/r/wezterm-config', purpose = '') => ({
    key,
    worktrees: [key],
    purpose,
    repoLabel: 'wezdeck',
    focus: { repo_root: root } as SessionCard,
  })

  it('shows only the repository for the primary checkout', () => {
    expect(chatPlace(chat('/r/wezterm-config'))).toBe('wezdeck')
  })

  it('adds a named workstation after the repository', () => {
    expect(chatPlace(chat('/w/wezterm-config/ux-patrol'))).toBe(
      'wezdeck/ux-patrol',
    )
    expect(chatPlace(chat('/w/wezterm-config/dev-inbox'))).toBe('wezdeck/inbox')
  })

  it('hides a generated session checkout name', () => {
    expect(chatPlace(chat('/w/wezterm-config/session-6ccd5a413c92e232'))).toBe(
      'wezdeck',
    )
  })

  it('names the session group after the place', () => {
    expect(
      chatPlace(
        chat(
          '/w/wezterm-config/session-6ccd5a413c92e232',
          '/r/wezterm-config',
          'Web 调试验收',
        ),
      ),
    ).toBe('wezdeck · Web 调试验收')
  })

  it('shows only the label outside a repository', () => {
    expect(chatPlace(chat('/tmp/x', ''))).toBe('wezdeck')
  })
})
