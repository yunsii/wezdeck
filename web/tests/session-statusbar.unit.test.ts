// covers: web/src/features/session-statusbar.tsx
// covers: web/src/features/agent-profiles.ts
// covers: web/src/lib/optimistic-state-project.ts
import { describe, expect, it } from 'vitest'

import { patchProfileRepoPermission } from '#/features/agent-profiles'
import type { AgentProfilesData } from '#/features/agent-profiles'
import { modelName, normalizeMode } from '#/features/session-statusbar'
import {
  applySessionDetailOverlay,
  isSessionCardOverlaySettled,
  isSessionDetailOverlaySettled,
} from '#/lib/optimistic-state-project'
import type { SessionOptimistic } from '#/lib/optimistic-state-project'
import type { SessionCard } from '#/features/session-card'
import type { Detail } from '#/features/session-detail-types'

describe('session statusbar helpers', () => {
  it('formats Claude and Gemini model ids cleanly', () => {
    expect(modelName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelName('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
    expect(modelName('gemini-4-neon-high')).toBe('Gemini 4 Neon (high)')
    expect(modelName('gemini-2.5-pro')).toBe('Gemini 2.5 Pro')
    expect(modelName('')).toBe('')
  })

  it('normalizes execution / auto modes across agents', () => {
    expect(normalizeMode('auto')).toBe('auto')
    expect(normalizeMode('full-access')).toBe('full-access')
    expect(normalizeMode('bypassPermissions')).toBe('full-access')
    expect(normalizeMode('accept-edits')).toBe('accept-edits')
    expect(normalizeMode('acceptEdits')).toBe('accept-edits')
    expect(normalizeMode('plan')).toBe('plan')
    expect(normalizeMode('default')).toBe('default')
    expect(normalizeMode('custom')).toBe('other')
    expect(normalizeMode('')).toBe('')
  })

  it('projects and settles optimistic permission mode switch overlays', () => {
    const base: Detail = {
      id: 's1',
      status: 'waiting',
      waiting_kind: 'permission_prompt',
      mode: 'auto',
      permission: { tool: 'run_command', text: 'git push' },
    }
    const overlay: SessionOptimistic = {
      id: 's1',
      opId: 'op-1',
      kind: 'restart',
      phase: 'in-flight',
      createdAt: 1000,
      ttlMs: 15_000,
      targetMode: 'full-access',
      baseline: { status: 'waiting', waitingKind: 'permission_prompt' },
    }
    const projected = applySessionDetailOverlay(base, overlay, 1010)
    expect(projected?.mode).toBe('full-access')
    expect(projected?.status).toBe('idle')
    expect(projected?.waiting_kind).toBeUndefined()
    expect(projected?.permission).toBeUndefined()

    const settling: SessionOptimistic = {
      ...overlay,
      phase: 'settling',
      acceptedAt: 1100,
    }
    expect(isSessionDetailOverlaySettled(settling, base, 1200)).toBe('active')
    expect(
      isSessionDetailOverlaySettled(
        settling,
        { ...base, status: 'idle', mode: 'full-access' },
        1200,
      ),
    ).toBe('settled')
    expect(
      isSessionDetailOverlaySettled(
        settling,
        { ...base, status: 'idle', mode: 'bypassPermissions' },
        1200,
      ),
    ).toBe('settled')
    expect(
      isSessionCardOverlaySettled(
        settling,
        { id: 's1', status: 'idle', ts: 1200 } as SessionCard,
        1200,
      ),
    ).toBe('settled')
  })

  it('patches and clears per-repository permission overrides on agent profiles', () => {
    const initial: AgentProfilesData = {
      default: 'agy',
      machine_default: 'agy',
      system_override: '',
      profiles: [{ id: 'agy', label: 'Antigravity' }],
    }
    const added = patchProfileRepoPermission(
      'agy',
      '/home/test/repo-a',
      'full-access',
    )(initial)
    expect(added.profiles[0].repo_permissions).toEqual({
      '/home/test/repo-a': 'full-access',
    })
    const cleared = patchProfileRepoPermission(
      'agy',
      '/home/test/repo-a',
      '',
    )(added)
    expect(cleared.profiles[0].repo_permissions).toBeUndefined()
  })
})
