// Ticket flow graph in `ticket api graph` (skills/agent-collab/lib/graph.py,
// schema/graph.schema.json, docs/collab-graph.md): split out of
// runtime-contract.ts, which wraps `collabGraphShape` in the collab envelope.
// A server-side projection of the store; the web never re-derives stages.
import { z } from '#/lib/zod'

const nstr = z.string().nullable().optional()
const nnum = z.number().nullable().optional()

export const collabGraphNodeStateSchema = z.enum([
  'pending',
  'queued',
  'running',
  'waiting_human',
  'done',
  'failed',
  'skipped',
  'untracked',
])

export const collabGraphActionSchema = z
  .object({
    verb: z.string(),
    label: z.string(),
    cli: z.string(),
    human_only: z.boolean().default(false),
  })
  .passthrough()

export const collabGraphNodeSchema = z
  .object({
    id: z.string(),
    stage: z.string(),
    label: z.string(),
    // unknown future states render as untracked instead of failing the parse
    state: collabGraphNodeStateSchema.catch('untracked'),
    detail: nstr,
    owner: nstr,
    ticket: nstr,
    started_at: nstr,
    ended_at: nstr,
    wall_ms: nnum,
    waiting_since: nstr,
    waiting_ms: nnum,
    gate: z
      .object({ gate: nstr, detail: nstr, ts: nstr })
      .passthrough()
      .nullable()
      .optional(),
    evidence: z.record(z.string(), z.unknown()).default({}),
    actions: z.array(collabGraphActionSchema).default([]),
  })
  .passthrough()

export const collabGraphShape = {
  ticket: z
    .object({
      id: z.string(),
      title: nstr,
      kind: nstr,
      status: nstr,
      phase: nstr,
      owner: nstr,
      parent: nstr,
    })
    .passthrough()
    .optional(),
  stages: z
    .array(
      z
        .object({
          key: z.string(),
          label: z.string(),
          nodes: z.array(z.string()),
        })
        .passthrough(),
    )
    .default([]),
  nodes: z.array(collabGraphNodeSchema).default([]),
  edges: z
    .array(
      z.object({ from: z.string(), to: z.string(), kind: nstr }).passthrough(),
    )
    .default([]),
  current: nstr,
  waiting_human: z.array(z.string()).default([]),
  seq_head: z.number().default(0),
  observed_at: nstr,
}

export type CollabGraphNode = z.infer<typeof collabGraphNodeSchema>
export type CollabGraphNodeState = z.infer<typeof collabGraphNodeStateSchema>
