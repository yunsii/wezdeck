// Session groups a conversation was split into (docs/session-groups.md): the
// host's `sessions` reply ties each member's card to its group
// (`spawn_group`), lists the members that have no session yet, and carries
// the proposals waiting for you. Pure helpers plus the one write; the list
// rows are session-spawn-rows.tsx, the card session-spawn-card.tsx.
import type { QueryClient } from '@tanstack/react-query'

import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import type { SessionCard } from './session-card'

/** a member without a session in the list yet */
export type SpawnPending = {
  key: string
  title: string
  repo_label: string
  agent: string
  /** stalled: what launched it is gone, the session may or may not exist */
  stage: 'planned' | 'starting' | 'failed' | 'stalled'
  error?: string
  /** its session.new job, when the web started it */
  job?: string
  depends_on?: Array<string>
}

export type SpawnGroup = {
  id: string
  name: string
  created_at: number
  pending: Array<SpawnPending>
}

export type SpawnTask = {
  key: string
  title: string
  goal: string
  done: Array<string>
  base: 'origin' | 'current'
  agent: string
  repo_label: string
  can_current?: boolean
  depends_on?: Array<string>
  env?: Array<string>
}

export type SpawnWarning = {
  kind: 'files' | 'env' | 'dirty'
  keys: Array<string>
  what?: string
}

export type SpawnProposal = {
  code: string
  session_id: string
  created_at: number
  group: string
  tasks: Array<SpawnTask>
  warnings: Array<SpawnWarning>
}

/** ticking brings along what the task waits for; unticking takes off what
 *  waits for it — the host refuses a task without its dependency */
export function toggleTask(
  tasks: Array<SpawnTask>,
  picked: Array<string>,
  key: string,
): Array<string> {
  const on = !picked.includes(key)
  const moved = new Set([key])
  for (let grew = true; grew;) {
    grew = false
    for (const task of tasks) {
      const deps = task.depends_on ?? []
      const linked = on
        ? moved.has(task.key)
          ? deps
          : []
        : deps.some((dep) => moved.has(dep))
          ? [task.key]
          : []
      for (const next of linked)
        if (!moved.has(next)) {
          moved.add(next)
          grew = true
        }
    }
  }
  const next = new Set(picked)
  for (const item of moved) {
    if (on) next.add(item)
    else next.delete(item)
  }
  return tasks.filter((task) => next.has(task.key)).map((task) => task.key)
}

/** a warning stands while every task it names is still ticked */
export const liveWarnings = (
  warnings: Array<SpawnWarning>,
  picked: Array<string>,
) => warnings.filter((w) => w.keys.every((key) => picked.includes(key)))

/** groups none of whose sessions is listed yet: no list row to sit in */
export function groupsWithoutRow(
  groups: Array<SpawnGroup>,
  rows: Array<SessionCard>,
) {
  const listed = new Set(rows.map((row) => row.spawn_group))
  return groups.filter((group) => !listed.has(group.id))
}

export type SpawnWrite =
  | {
      op: 'start'
      code: string
      tasks: Array<Pick<SpawnTask, 'key' | 'title' | 'goal' | 'base' | 'agent'>>
    }
  | { op: 'dismiss'; code: string }
  | { op: 'retry' | 'drop'; group: string; member: string }

export async function writeSpawn(client: QueryClient, args: SpawnWrite) {
  const n = args.op === 'start' ? args.tasks.length : undefined
  try {
    const reply = await hostWrite('session.spawn', args)
    trace('session-spawn', { op: args.op, n })
    return reply
  } catch (error) {
    trace('session-spawn', { op: args.op, n, error: String(error) })
    throw error
  } finally {
    // the card or row goes with the fresh list, not before the host agreed
    await client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
  }
}
