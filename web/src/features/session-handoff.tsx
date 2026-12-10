// 接力 / 空白开始: replace this pane's agent with another. Handoff pastes a
// continuation brief built from the source transcript; a blank switch does not
// read it or send a first prompt. Relay `session.handoff` →
// scripts/runtime/session-handoff.sh (sticks the target agent on the window for
// later F5). Same agent → use 新开会话 instead.
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRightLeft, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { CARRY_TOAST } from '#/lib/page-toasts'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { trace } from '#/lib/client-trace'
import { useLocale } from '#/lib/locale-context'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { useSessions } from './console-sessions'
import { useAgentProfiles } from './agent-profiles'
import { AgentAvatar, agentLabel } from './agent-avatar'
import { seedQueuedPending } from './session-send'

const AGENTS = ['claude', 'codex', 'grok', 'agy'] as const
type Agent = (typeof AGENTS)[number]

type Job = {
  job: string
  stage: 'starting' | 'sending' | 'done' | 'failed'
  from_id: string
  to_agent: string
  worktree?: string
  pane?: string
  mode: 'handoff' | 'switch'
  session_id?: string
  /** pasted brief — seed a queued bubble before the transcript poll */
  brief?: string
  error?: string
}

type SessionRow = { id: string; tmux_pane?: string; worktree?: string }

type HandoffMode = 'handoff' | 'switch'

function currentAgent(agent?: string): Agent | '' {
  return (
    AGENTS.find(
      (candidate) => candidate === (agent || '').replace(/\.real$/, ''),
    ) ?? ''
  )
}

function handoffTargets(
  current: Agent | '',
  profile: string | undefined,
  enabled: Array<string>,
) {
  return AGENTS.filter(
    (candidate) =>
      (candidate !== current ||
        (candidate === 'claude' &&
          profile?.startsWith('claude_') &&
          profile !== 'claude')) &&
      enabled.includes(candidate),
  )
}

/** 接力 / 空白开始: a two-way switch, not cards — the agents below are cards */
function ModeSelector({
  mode,
  onChange,
}: {
  mode: HandoffMode
  onChange: (mode: HandoffMode) => void
}) {
  const { t } = useLingui()
  return (
    <div
      data-testid="session-handoff-mode"
      className="grid grid-cols-2 gap-1 rounded-control bg-brand-deck p-1"
      role="radiogroup"
      aria-label={t`Switch mode`}
    >
      {(
        [
          ['handoff', t`Hand off`, t`Carry a brief`, ArrowRightLeft],
          ['switch', t`Start blank`, t`No context`, RotateCcw],
        ] as const
      ).map(([value, label, description, Icon]) => (
        <Button
          key={value}
          type="button"
          variant="plain"
          role="radio"
          aria-checked={mode === value}
          onClick={() => onChange(value)}
          className={`flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-card px-2 text-caption ${
            mode === value
              ? 'bg-brand-surface font-medium text-brand-text shadow-sm'
              : 'text-brand-muted'
          }`}
        >
          <Icon size={15} aria-hidden className="shrink-0" />
          {label}
          <span className="text-meta font-normal text-brand-muted">
            {description}
          </span>
        </Button>
      ))}
    </div>
  )
}

function followHandoffId(
  job: Job | undefined,
  id: string,
  before: Set<string>,
  rows: Array<SessionRow> | undefined,
) {
  if (job?.stage !== 'done') return undefined
  if (job.session_id) return job.session_id
  return (
    rows?.find(
      (row) =>
        row.tmux_pane === job.pane && !before.has(row.id) && row.id !== id,
    )?.id ||
    rows?.find(
      (row) =>
        row.worktree &&
        row.worktree === job.worktree &&
        !before.has(row.id) &&
        row.id !== id,
    )?.id
  )
}

export function HandoffActions({
  id,
  agent,
  agentProfile,
  disabled,
  onDone,
}: {
  id: string
  agent?: string
  agentProfile?: string
  disabled: boolean
  onDone: () => void
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const navigate = useNavigate()
  const client = useQueryClient()
  const sessions = useSessions()
  const profiles = useAgentProfiles()
  const current = currentAgent(agent)
  const targets = handoffTargets(
    current,
    agentProfile,
    profiles.data?.profiles
      .filter((row) => !row.disabled)
      .map((row) => row.id) ?? [],
  )
  const [to, setTo] = useState<Agent | null>(null)
  const [mode, setMode] = useState<HandoffMode>('handoff')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [jobId, setJobId] = useState('')
  const before = useRef<Set<string>>(new Set())
  const opened = useRef('')

  const job = useQuery({
    queryKey: ['remote', 'session.handoff.job', jobId],
    enabled: Boolean(jobId),
    refetchInterval: (query) =>
      query.state.data &&
      ['done', 'failed'].includes(query.state.data.job.stage)
        ? false
        : 800,
    queryFn: async () =>
      (await hostRead('session.handoff.job', { job: jobId })) as { job: Job },
  })
  const currentJob = job.data?.job
  const followId = followHandoffId(
    currentJob,
    id,
    before.current,
    sessions.data?.sessions,
  )

  useEffect(() => {
    if (!followId || !jobId || opened.current === jobId) return
    opened.current = jobId
    if (currentJob?.brief) {
      seedQueuedPending(followId, currentJob.brief, { note: t`Handoff brief` })
    }
    void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
    void client.invalidateQueries({ queryKey: ['remote', 'session', followId] })
    onDone()
    const toAgent = agentLabel(currentJob?.to_agent ?? 'agent')
    toast(
      currentJob?.mode === 'switch'
        ? t`Switched to ${toAgent}`
        : t`Handed off to ${toAgent}`,
      // it announces the page the navigation below opens
      { className: CARRY_TOAST },
    )
    void navigate({
      to: '/{-$locale}/console/sessions/$id',
      params: { locale: locale === 'en' ? undefined : locale, id: followId },
    })
  }, [followId, jobId, navigate, locale, onDone, currentJob, client, t])

  useEffect(() => {
    if (currentJob?.stage !== 'failed') return
    setError(currentJob.error || t`Handoff failed`)
    setJobId('')
  }, [currentJob?.stage, currentJob?.error, t])
  if (!current || targets.length === 0) {
    return null
  }

  const action =
    'flex min-h-11 items-center justify-center gap-1.5 rounded-card px-2 text-caption disabled:opacity-40'
  const busy = Boolean(jobId) && currentJob?.stage !== 'failed'

  if (busy) {
    const progress =
      currentJob?.stage === 'sending'
        ? t`Sending the handoff brief…`
        : t`Switching agent…`
    return (
      <div
        data-testid="session-handoff-progress"
        className="grid gap-1.5 rounded-card bg-brand-deck p-2"
      >
        <p className="px-1 text-caption text-brand-muted">{progress}</p>
      </div>
    )
  }

  const target = to && targets.includes(to) ? to : targets[0]
  const name = agentLabel(target)
  const run = async () => {
    setError('')
    trace('session-handoff', { from: current, to: target, mode })
    before.current = new Set(
      (sessions.data?.sessions ?? []).map((row) => row.id),
    )
    try {
      const res = (await hostWrite('session.handoff', {
        id,
        to: target,
        note: mode === 'handoff' ? note.trim() : '',
        mode,
      })) as { job: string }
      setJobId(res.job)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div
      role="group"
      aria-label={t`Hand off to another agent`}
      data-testid="session-handoff"
      className="grid gap-2 px-1"
    >
      <p className="text-meta text-brand-label">{t`Switch to`}</p>
      <div
        role="radiogroup"
        aria-label={t`Switch to`}
        className="grid grid-cols-2 gap-1.5"
      >
        {targets.map((candidate) => (
          <Button
            key={candidate}
            variant="key"
            type="button"
            role="radio"
            aria-checked={candidate === target}
            disabled={disabled}
            data-handoff={candidate}
            onClick={() => {
              setTo(candidate)
              setError('')
            }}
            className={`${action} ${
              candidate === target ? 'ring-2 ring-brand-running ring-inset' : ''
            }`}
          >
            <span aria-hidden className="inline-flex shrink-0">
              <AgentAvatar agent={candidate} size={24} />
            </span>
            <span className="min-w-0 truncate">{agentLabel(candidate)}</span>
          </Button>
        ))}
      </div>
      <ModeSelector mode={mode} onChange={setMode} />
      <p className="text-caption text-brand-muted">
        {mode === 'handoff'
          ? t`Replace this pane with ${name}. The source transcript stays on disk; a short brief is pasted as the first message. Later F5 keeps ${name}. Does not recycle the worktree.`
          : t`Replace this pane with a blank ${name}. No continuation brief or first message is sent, and the old transcript is not read. The worktree stays unchanged; later F5 keeps ${name}.`}
      </p>
      {mode === 'handoff' ? (
        <label className="grid gap-1 text-caption text-brand-muted">
          {t`Optional note`}
          <Input
            data-testid="session-handoff-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={2000}
            placeholder={t`What should the next agent do first?`}
          />
        </label>
      ) : null}
      {error ? <p className="text-caption text-brand-danger">{error}</p> : null}
      <Button
        variant="solid"
        type="button"
        data-handoff-confirm
        disabled={disabled}
        onClick={() => void run()}
        className={action}
      >
        {mode === 'handoff'
          ? t`Hand off to ${name}`
          : t`Blank switch to ${name}`}
      </Button>
    </div>
  )
}
