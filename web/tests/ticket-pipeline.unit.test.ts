import { describe, expect, it } from 'vitest'

import type { CollabGraph, CollabGraphNode } from '#/lib/runtime-contract'
import {
  defaultStage,
  nodeTone,
  stageCount,
  stageNodes,
  stageTone,
} from '#/features/ticket-pipeline'
import { isLifecycleEvent } from '#/features/ticket-timeline'
import { formatRepoRoute } from '#/features/tickets-view'

function node(
  id: string,
  stage: string,
  state: CollabGraphNode['state'],
): CollabGraphNode {
  return {
    id,
    stage,
    label: id,
    state,
    detail: null,
    owner: null,
    ticket: null,
    started_at: null,
    ended_at: null,
    wall_ms: null,
    waiting_since: null,
    waiting_ms: null,
    gate: null,
    evidence: {},
    actions: [],
  }
}

describe('flow graph helpers (server graph → stage strip)', () => {
  it('a stage waiting on a human outranks failures and running work', () => {
    expect(
      stageTone([
        node('a', 'children', 'running'),
        node('b', 'children', 'failed'),
        node('c', 'children', 'waiting_human'),
      ]),
    ).toBe('waiting')
    expect(
      stageTone([
        node('a', 'children', 'running'),
        node('b', 'children', 'failed'),
      ]),
    ).toBe('error')
    expect(stageTone([node('a', 'children', 'queued')])).toBe('running')
  })

  it('done only when something finished and the rest was skipped', () => {
    expect(
      stageTone([node('a', 'verify', 'done'), node('b', 'verify', 'skipped')]),
    ).toBe('done')
    expect(stageTone([node('a', 'verify', 'skipped')])).toBe('muted')
    expect(stageTone([node('a', 'deliver', 'untracked')])).toBe('muted')
    expect(nodeTone('untracked')).toBe('muted')
  })

  it('counts done children only for multi-node stages', () => {
    expect(stageCount([node('a', 'plan', 'done')])).toBeUndefined()
    expect(
      stageCount([
        node('a', 'children', 'done'),
        node('b', 'children', 'running'),
        node('c', 'children', 'done'),
      ]),
    ).toBe('2/3')
  })

  it('opens the stage holding the current node, else the last stage', () => {
    const graph: CollabGraph = {
      v: 1,
      ok: true,
      stages: [
        { key: 'intake', label: '来源', nodes: ['intake'] },
        { key: 'plan', label: '拆分', nodes: ['plan'] },
        { key: 'close', label: '收尾', nodes: ['close'] },
      ],
      nodes: [
        node('intake', 'intake', 'done'),
        node('plan', 'plan', 'waiting_human'),
        node('close', 'close', 'done'),
      ],
      edges: [],
      current: 'plan',
      waiting_human: ['plan'],
      seq_head: 1,
    }
    expect(defaultStage(graph)).toBe('plan')
    expect(defaultStage({ ...graph, current: null })).toBe('close')
    expect(stageNodes(graph, graph.stages[1]).map((n) => n.id)).toEqual([
      'plan',
    ])
  })
})

describe('isLifecycleEvent', () => {
  it('hides per-tool chatter and keeps scheduling / lifecycle events', () => {
    expect(isLifecycleEvent({ kind: 'tool' })).toBe(false)
    expect(isLifecycleEvent({ kind: 'session_init' })).toBe(false)
    expect(isLifecycleEvent({ kind: 'scheduler_start' })).toBe(true)
    expect(isLifecycleEvent({ kind: 'queued' })).toBe(true)
    expect(isLifecycleEvent({ kind: 'dispatched' })).toBe(true)
    expect(isLifecycleEvent({ kind: 'milestone' })).toBe(true)
    expect(isLifecycleEvent({ kind: 'merge' })).toBe(true)
    expect(isLifecycleEvent({ kind: 'verify' })).toBe(true)
  })
})

describe('formatRepoRoute', () => {
  it('suppresses self-arrows and joins multi-repo targets', () => {
    expect(formatRepoRoute('fe1', 'fe1', ['fe1'])).toBe('fe1')
    expect(formatRepoRoute('fe1', 'repo-a', ['repo-a'])).toBe('fe1 → repo-a')
    expect(formatRepoRoute('fe1', 'repo-a', ['repo-a', 'repo-b'])).toBe(
      'fe1 → repo-a, repo-b',
    )
    expect(formatRepoRoute('human', 'repo-a', ['repo-a'])).toBe(
      'human → repo-a',
    )
    expect(formatRepoRoute(null, 'repo-a', ['repo-a'])).toBe('repo-a')
  })
})
