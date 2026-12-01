// Ticket flow graph: stage strip + node panel + live progress banner.
// Stages, node states, wait times and next actions come from `ticket api
// graph` (skills/agent-collab/lib/graph.py, docs/collab-graph.md) — the web
// never re-derives them from `api show`. Keyboard: ←/→ (Home/End) move
// between stages, ↓ enters the node list, ↑/↓ move between nodes.
import { useLingui } from '@lingui/react/macro'
import { ChevronRight, Copy, ExternalLink } from 'lucide-react'
import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { toast } from 'sonner'

import { Led } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import type { LedTone } from '#/components/deck/led'
import { copyText } from '#/lib/clipboard'
import { useCollab } from '#/lib/collab-query'
import type {
  CollabGraph,
  CollabGraphNode,
  CollabGraphNodeState,
  CollabShow,
} from '#/lib/runtime-contract'
import { cn } from '#/lib/utils'
import { formatDuration } from './console-shared'
import { useAgo } from './tickets-view'

type GraphStage = CollabGraph['stages'][number]

export function nodeTone(state: CollabGraphNodeState): LedTone {
  switch (state) {
    case 'running':
    case 'queued':
      return 'running'
    case 'waiting_human':
      return 'waiting'
    case 'done':
      return 'done'
    case 'failed':
      return 'error'
    default:
      return 'muted'
  }
}

/** One light per stage: whatever needs a human wins, then failures, then work. */
export function stageTone(nodes: Array<CollabGraphNode>): LedTone {
  const states = new Set(nodes.map((n) => n.state))
  if (states.has('waiting_human')) return 'waiting'
  if (states.has('failed')) return 'error'
  if (states.has('running') || states.has('queued')) return 'running'
  if (
    nodes.length > 0 &&
    nodes.every((n) => n.state === 'done' || n.state === 'skipped') &&
    nodes.some((n) => n.state === 'done')
  )
    return 'done'
  return 'muted'
}

/** `3/5` for multi-node stages (children); nothing for single-node stages. */
export function stageCount(nodes: Array<CollabGraphNode>): string | undefined {
  if (nodes.length < 2) return undefined
  return `${nodes.filter((n) => n.state === 'done').length}/${nodes.length}`
}

export function stageNodes(
  graph: CollabGraph,
  stage: GraphStage,
): Array<CollabGraphNode> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  return stage.nodes
    .map((id) => byId.get(id))
    .filter((n): n is CollabGraphNode => Boolean(n))
}

/** The stage to open first: where the ball is (current node), else the last one. */
export function defaultStage(graph: CollabGraph): string | undefined {
  const current = graph.nodes.find((n) => n.id === graph.current)
  return current?.stage ?? graph.stages.at(-1)?.key
}

function useStageLabel() {
  const { t } = useLingui()
  const labels: Record<string, string> = {
    intake: t`Source`,
    plan: t`Plan`,
    research: t`Research`,
    develop: t`Develop`,
    children: t`Workers`,
    integrate: t`Merge`,
    verify: t`Verify`,
    deliver: t`Ship`,
    close: t`Close`,
  }
  return (stage: GraphStage) => labels[stage.key] ?? stage.label
}

function useNodeStateLabel() {
  const { t } = useLingui()
  const labels: Record<CollabGraphNodeState, string> = {
    pending: t`not started`,
    queued: t`queued`,
    running: t`running`,
    waiting_human: t`waiting on you`,
    done: t`done`,
    failed: t`failed`,
    skipped: t`skipped`,
    untracked: t`not recorded`,
  }
  return (state: CollabGraphNodeState) => labels[state]
}

export function useGateLabel() {
  const { t } = useLingui()
  const labels: Record<string, string> = {
    deps: t`Waiting on dependencies`,
    path_overlap: t`Waiting on overlapping scope`,
    mem: t`Waiting on memory gate`,
    slot: t`Waiting on parallel slot`,
    repo_cap: t`Waiting on repo cap`,
    session: t`Held by interactive session`,
    blocked: t`Blocked by dependency`,
  }
  return (gate?: string | null, detail?: string | null) => {
    if (!gate) return ''
    const base = labels[gate] ?? gate
    return detail ? `${base} · ${detail}` : base
  }
}

function evidenceLines(node: CollabGraphNode): Array<string> {
  const ev = node.evidence
  const out: Array<string> = []
  const runs = Array.isArray(ev.runs) ? ev.runs.length : 0
  if (runs > 0) out.push(`runs ${runs}`)
  if (typeof ev.branch === 'string' && ev.branch) out.push(ev.branch)
  if (Array.isArray(ev.scope) && ev.scope.length > 0)
    out.push(ev.scope.map(String).join(' '))
  if (typeof ev.solution_doc === 'string' && ev.solution_doc)
    out.push(ev.solution_doc)
  return out
}

function NodeRow({
  node,
  onOpen,
  onKeyDown,
}: {
  node: CollabGraphNode
  onOpen?: (id: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => void
}) {
  const { t } = useLingui()
  const stateLabel = useNodeStateLabel()
  const gateLabel = useGateLabel()
  const findings = Array.isArray(node.evidence.findings)
    ? node.evidence.findings.map(String).slice(0, 3)
    : []
  const originUrl =
    typeof node.evidence.origin_url === 'string'
      ? node.evidence.origin_url
      : null
  const waited =
    node.waiting_ms != null ? formatDuration(node.waiting_ms) : null
  const time =
    waited != null
      ? t`waited ${waited}`
      : node.wall_ms != null
        ? formatDuration(node.wall_ms)
        : null
  const evidence = evidenceLines(node)
  const copy = async (cli: string) => {
    try {
      await copyText(cli)
      toast.success(t`Command copied`)
    } catch {
      toast.error(t`Copy failed`)
    }
  }

  return (
    <li
      tabIndex={-1}
      data-node={node.id}
      data-node-state={node.state}
      onKeyDown={onKeyDown}
      className="grid gap-1 py-2 outline-none first:pt-0 last:pb-0 focus-visible:bg-brand-deck"
    >
      <div className="flex min-w-0 items-center gap-2 text-caption">
        <Led tone={nodeTone(node.state)} size={9} />
        <span className="min-w-0 truncate font-medium text-brand-text">
          {node.label}
        </span>
        <span className="shrink-0 text-meta text-brand-muted">
          {stateLabel(node.state)}
        </span>
        {time ? (
          <span className="shrink-0 font-mono text-meta text-brand-label tabular-nums">
            {time}
          </span>
        ) : null}
        {node.ticket && onOpen ? (
          <Button
            variant="ghost"
            size="none"
            type="button"
            data-testid="graph-node-open"
            onClick={() => onOpen(node.ticket!)}
            className="ml-auto shrink-0 rounded-control px-1.5 text-meta text-brand-muted hover:text-brand-text"
          >
            {t`Open`}
          </Button>
        ) : null}
        {originUrl ? (
          <a
            href={originUrl}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex shrink-0 items-center gap-1 text-meta text-brand-muted hover:text-brand-text"
          >
            <ExternalLink size={12} aria-hidden />
            {t`Source`}
          </a>
        ) : null}
      </div>
      {node.gate?.gate ? (
        <p className="pl-[17px] text-meta text-status-running">
          {gateLabel(node.gate.gate, node.gate.detail)}
        </p>
      ) : null}
      {node.detail ? (
        <p
          className="line-clamp-2 pl-[17px] text-meta text-brand-muted"
          title={node.detail}
        >
          {node.detail}
        </p>
      ) : null}
      {evidence.length > 0 ? (
        <p className="truncate pl-[17px] font-mono text-meta text-brand-label">
          {evidence.join(' · ')}
        </p>
      ) : null}
      {findings.length > 0 ? (
        <ul className="grid gap-0.5 pl-[17px] text-meta text-status-error">
          {findings.map((f) => (
            <li key={f} className="truncate" title={f}>
              {f}
            </li>
          ))}
        </ul>
      ) : null}
      {node.actions.length > 0 ? (
        <ul className="grid gap-1 pl-[17px]" data-testid="graph-node-actions">
          {node.actions.map((action) => (
            <li
              key={`${action.verb}:${action.cli}`}
              data-action={action.verb}
              className="flex min-w-0 items-center gap-2 text-meta"
            >
              <span className="shrink-0 text-brand-text">{action.label}</span>
              {action.human_only ? (
                <span className="shrink-0 rounded-control bg-status-waiting/10 px-1 text-status-waiting">
                  {t`you only`}
                </span>
              ) : null}
              <code
                className="min-w-0 truncate font-mono text-brand-label"
                title={action.cli}
              >
                {action.cli}
              </code>
              <Button
                variant="ghost"
                size="none"
                type="button"
                aria-label={t`Copy command`}
                onClick={() => void copy(action.cli)}
                className="ml-auto shrink-0 rounded-control p-1 text-brand-muted hover:text-brand-text"
              >
                <Copy size={12} aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

export function TicketPipeline({
  data,
  poll,
  onOpen,
}: {
  data: CollabShow
  poll?: number
  onOpen?: (id: string) => void
}) {
  const { t } = useLingui()
  const ago = useAgo()
  const stageLabel = useStageLabel()
  const ticket = data.ticket
  const graphQuery = useCollab(
    'graph',
    { id: ticket?.id },
    {
      enabled: Boolean(ticket?.id) && typeof window !== 'undefined',
      refetchInterval: poll,
      keepPrevious: true,
    },
  )
  const [picked, setPicked] = useState<string | null>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLUListElement>(null)
  if (!ticket) return null

  const graph =
    graphQuery.data?.ok && graphQuery.data.ticket?.id === ticket.id
      ? graphQuery.data
      : undefined
  const stages = graph?.stages ?? []
  const selected =
    graph && (stages.find((s) => s.key === picked)?.key ?? defaultStage(graph))
  const selectedStage = stages.find((s) => s.key === selected)
  const panelNodes =
    graph && selectedStage ? stageNodes(graph, selectedStage) : []
  const waiting = graph
    ? graph.nodes.filter((n) => graph.waiting_human.includes(n.id))
    : []

  const schedulerAlive = Boolean(data.collab?.scheduler?.alive)
  const progressText = ticket.progress?.message?.trim() ?? ''
  const milestoneText = ticket.last_milestone?.text.trim() ?? ''
  const liveText =
    milestoneText && milestoneText !== progressText
      ? progressText
        ? `${progressText} · ${milestoneText}`
        : milestoneText
      : progressText || milestoneText
  const liveTs = ticket.last_milestone?.ts ?? ticket.progress?.ts

  const focusStage = (key: string) => {
    setPicked(key)
    tabsRef.current
      ?.querySelector<HTMLButtonElement>(`[data-stage="${key}"]`)
      ?.focus()
  }
  const focusNode = (index: number) => {
    const items =
      panelRef.current?.querySelectorAll<HTMLLIElement>(':scope > li')
    if (!items || items.length === 0) return
    items[Math.max(0, Math.min(index, items.length - 1))].focus()
  }
  const onStageKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = stages.findIndex((s) => s.key === selected)
    const go = (i: number) => {
      focusStage(stages[(i + stages.length) % stages.length].key)
    }
    if (event.key === 'ArrowRight') go(index + 1)
    else if (event.key === 'ArrowLeft') go(index - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(stages.length - 1)
    else if (event.key === 'ArrowDown') focusNode(0)
    else return
    event.preventDefault()
  }
  const onNodeKey =
    (index: number) => (event: KeyboardEvent<HTMLLIElement>) => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'ArrowDown') focusNode(index + 1)
      else if (event.key === 'ArrowUp') {
        if (index === 0 && selected) focusStage(selected)
        else focusNode(index - 1)
      } else return
      event.preventDefault()
    }

  return (
    <section
      aria-label={t`Workflow progress`}
      data-testid="ticket-pipeline"
      data-graph={graph ? 'ready' : graphQuery.isPending ? 'loading' : 'none'}
      className="grid gap-2 rounded-card border border-brand-border bg-brand-surface px-3 py-2.5"
    >
      {waiting.length > 0 ? (
        <p
          data-testid="graph-waiting"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-status-waiting"
        >
          <span className="shrink-0 font-medium">{t`Waiting on you:`}</span>
          {waiting.map((n) => (
            <Button
              key={n.id}
              variant="ghost"
              size="none"
              type="button"
              onClick={() => focusStage(n.stage)}
              className="min-w-0 truncate rounded-control px-1 underline-offset-2 hover:underline"
            >
              {n.label}
            </Button>
          ))}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
        <div
          ref={tabsRef}
          role="tablist"
          aria-label={t`Stages`}
          className="flex flex-wrap items-center gap-x-1 gap-y-1.5"
        >
          {graph
            ? stages.map((stage, index) => {
                const nodes = stageNodes(graph, stage)
                const tone = stageTone(nodes)
                const count = stageCount(nodes)
                const isSelected = stage.key === selected
                const isCurrent = nodes.some((n) => n.id === graph.current)
                return (
                  <span key={stage.key} className="flex items-center gap-1">
                    {index > 0 ? (
                      <ChevronRight
                        size={12}
                        aria-hidden
                        className="shrink-0 text-brand-border"
                      />
                    ) : null}
                    <Button
                      variant="ghost"
                      size="none"
                      type="button"
                      role="tab"
                      id={`graph-tab-${stage.key}`}
                      data-stage={stage.key}
                      data-step-tone={tone}
                      aria-selected={isSelected}
                      aria-controls="graph-panel"
                      aria-current={isCurrent ? 'step' : undefined}
                      tabIndex={isSelected ? 0 : -1}
                      onClick={() => setPicked(stage.key)}
                      onKeyDown={onStageKey}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-control px-1.5 py-0.5 text-meta tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-brand-accent',
                        isSelected
                          ? 'bg-brand-deck font-medium text-brand-text ring-1 ring-brand-border'
                          : tone === 'done'
                            ? 'text-brand-muted hover:text-brand-text'
                            : 'text-brand-label hover:text-brand-text',
                      )}
                    >
                      <Led tone={tone} size={9} />
                      <span>{stageLabel(stage)}</span>
                      {count ? (
                        <span className="font-mono text-brand-label">
                          {count}
                        </span>
                      ) : null}
                    </Button>
                  </span>
                )
              })
            : null}
        </div>
        {schedulerAlive ? (
          <span className="ml-auto flex items-center gap-1.5 rounded-control bg-brand-running/10 px-2 py-0.5 text-meta font-medium text-status-running">
            <Led tone="running" size={8} />
            <span>{t`Scheduler active`}</span>
          </span>
        ) : null}
      </div>
      {graph && selectedStage ? (
        <ul
          ref={panelRef}
          id="graph-panel"
          role="tabpanel"
          aria-labelledby={`graph-tab-${selectedStage.key}`}
          data-testid="graph-panel"
          className="grid divide-y divide-brand-border/60 border-t border-brand-border/60 pt-2"
        >
          {panelNodes.map((node, index) => (
            <NodeRow
              key={node.id}
              node={node}
              onOpen={onOpen}
              onKeyDown={onNodeKey(index)}
            />
          ))}
        </ul>
      ) : null}
      {liveText ? (
        <div
          data-testid="ticket-pipeline-progress"
          className="flex min-w-0 items-baseline justify-between gap-2 border-t border-brand-border/60 pt-1.5 text-meta"
        >
          <span className="min-w-0 truncate text-brand-muted" title={liveText}>
            {liveText}
          </span>
          {liveTs ? (
            <span className="shrink-0 font-mono text-brand-label tabular-nums">
              {ago(liveTs)}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
