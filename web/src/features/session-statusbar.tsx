// The session's status under the composer, two lines of essentials:
//
//   agent:    model · effort · Fast · mode · background tasks
//   checkout: git changes
//
// Branch and worktree identity live in session information's technical details;
// this bar keeps only state that can change the next action.
import { useLingui } from '@lingui/react/macro'
import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import {
  Brain,
  Check,
  ChevronsUpDown,
  Radio,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  SquareTerminal,
  Zap,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import {
  AGENT_MARKS,
  SessionTag,
  TagLine,
} from '#/components/deck/session-tags'
import type { Tone } from '#/components/deck/session-tags'
import { Button } from '#/components/ui/button'
import { PopoverContent } from '#/components/ui/popover'
import { cn } from '#/lib/utils'
import { AgentBrandMark, agentFamily } from './agent-avatar'
import type { Detail } from './console-sessions'
import { BackgroundTasks } from './session-background'
import { GitStatusButton } from './session-git'
import { UsageTag, usageMetrics } from './session-usage'

/** what the status bar adds to the session reply (session_env.go) */
export type StatusFields = {
  worktrees?: Array<{ path: string; branch?: string; current?: boolean }>
  restart_pending?: boolean
}

const trigger =
  'session-tag cursor-pointer text-meta outline-none focus-visible:ring-2 focus-visible:ring-brand-running'

/** claude-opus-5-5 → Opus 5.5; gemini-4-neon-high → Gemini 4 Neon (high) */
export function modelName(id?: string) {
  if (!id) return ''
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id)
  if (claude) {
    const family = claude[1]
    return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`
  }
  const gemini = /^gemini-(.+)$/.exec(id)
  if (gemini) {
    const parts = gemini[1].split('-').filter(Boolean)
    const efforts = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
    const last = parts.at(-1)
    const effort = last && efforts.has(last) ? parts.pop() : ''
    const title = parts
      .map((part) =>
        /^[a-z]/.test(part)
          ? part.charAt(0).toUpperCase() + part.slice(1)
          : part,
      )
      .join(' ')
    return effort ? `Gemini ${title} (${effort})` : `Gemini ${title}`
  }
  return id
}

export type ModeKind =
  'auto' | 'full-access' | 'accept-edits' | 'plan' | 'default' | 'other'

export function normalizeMode(mode?: string): ModeKind | '' {
  const s = (mode ?? '').trim().toLowerCase()
  if (!s) return ''
  if (s === 'auto') return 'auto'
  if (s === 'full-access' || s === 'bypasspermissions' || s === 'dontask')
    return 'full-access'
  if (s === 'accept-edits' || s === 'acceptedits') return 'accept-edits'
  if (s === 'plan') return 'plan'
  if (s === 'default') return 'default'
  return 'other'
}

export type SwitchablePermission = 'auto' | 'full-access'

export function useSwitchPermission(
  enabled: boolean,
  run?: (
    action: 'key' | 'session.restart',
    args: Record<string, unknown>,
  ) => Promise<boolean>,
) {
  const { t } = useLingui()
  if (!enabled || !run) return undefined
  return (permission: SwitchablePermission) => {
    void run('session.restart', { permission }).then((ok) => {
      if (!ok) return
      toast.success(
        permission === 'full-access'
          ? t`Switched to Full access`
          : t`Switched to Auto`,
      )
    })
  }
}

function ModeTag({
  mode,
  family,
  busy,
  switching,
  onSwitchPermission,
}: {
  mode: string
  family: string
  busy?: boolean
  switching?: boolean
  onSwitchPermission?: (permission: SwitchablePermission) => void
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const kind = normalizeMode(mode)
  if (!kind) return null
  const config: Record<
    ModeKind,
    { label: string; hint: string; tone: Tone; icon: typeof Shield }
  > = {
    auto: {
      label: t`Auto`,
      hint: t`Auto mode enabled`,
      tone: 'done',
      icon: ShieldCheck,
    },
    'full-access': {
      label: t`Full access`,
      hint: t`Full access: auto-approves all actions`,
      tone: 'waiting',
      icon: ShieldAlert,
    },
    'accept-edits': {
      label: t`Accept edits`,
      hint: t`Auto-approves edits; auto mode off`,
      tone: 'accent',
      icon: Shield,
    },
    plan: {
      label: t`Plan`,
      hint: t`Plan mode`,
      tone: 'accent',
      icon: Shield,
    },
    default: {
      label: t`Auto off`,
      hint: t`Default mode: auto mode is off`,
      tone: 'neutral',
      icon: ShieldOff,
    },
    other: {
      label: mode,
      hint: t`Execution mode: ${mode}`,
      tone: 'neutral',
      icon: Shield,
    },
  }
  const item = config[kind]
  const Icon = item.icon
  if (!onSwitchPermission) {
    return (
      <SessionTag
        testId="status-mode"
        tone={item.tone}
        icon={Icon}
        hint={item.hint}
      >
        {item.label}
      </SessionTag>
    )
  }
  const choices: Array<{
    value: SwitchablePermission
    label: string
    detail: string
    icon: typeof Shield
    toneClass: string
  }> = [
    {
      value: 'auto',
      label: t`Auto`,
      detail: t`Auto mode; prompts on sensitive actions`,
      icon: ShieldCheck,
      toneClass: 'text-status-done',
    },
    {
      value: 'full-access',
      label: t`Full access`,
      detail: t`Auto-approves all actions without prompting`,
      icon: ShieldAlert,
      toneClass: 'text-status-waiting',
    },
  ]
  const pick = (next: SwitchablePermission) => {
    setOpen(false)
    if (next === kind || switching) return
    onSwitchPermission(next)
  }
  const triggerLabel = `${item.hint} · ${t`Click to switch permission mode`}`
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        data-tone={item.tone}
        data-testid="status-mode"
        aria-label={triggerLabel}
        title={triggerLabel}
        disabled={switching}
        className={cn(trigger, switching && 'opacity-60')}
      >
        <Icon size={11} aria-hidden className="shrink-0" />
        {item.label}
        <ChevronsUpDown size={10} aria-hidden className="shrink-0 opacity-70" />
      </PopoverPrimitive.Trigger>
      <PopoverContent
        side="top"
        sideOffset={6}
        data-testid="mode-switcher-popover"
        className="w-[min(19rem,calc(100vw-2rem))] p-1.5"
      >
        <div className="px-2 py-1">
          <div className="text-caption font-medium text-brand-text">
            {t`Permission mode`}
          </div>
          <div className="text-meta text-brand-muted">
            {t`Updates this repository's permission for this agent and restarts this conversation`}
          </div>
        </div>
        <div
          role="menu"
          aria-label={t`Permission mode`}
          className="mt-1 grid gap-0.5"
        >
          {choices.map((choice) => {
            const ChoiceIcon = choice.icon
            const active = kind === choice.value
            return (
              <Button
                key={choice.value}
                variant="plain"
                size="none"
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-testid={`mode-option-${choice.value}`}
                onClick={() => pick(choice.value)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-control px-2.5 py-2 text-left outline-none transition-colors hover:bg-brand-soft focus-visible:ring-2 focus-visible:ring-brand-running',
                  active && 'bg-brand-soft',
                )}
              >
                <ChoiceIcon
                  size={15}
                  aria-hidden
                  className={cn('shrink-0', choice.toneClass)}
                />
                <span className="grid min-w-0 flex-1">
                  <span className="text-caption font-medium text-brand-text">
                    {choice.label}
                  </span>
                  <span className="text-meta text-brand-muted">
                    {choice.detail}
                  </span>
                </span>
                {active ? (
                  <Check
                    size={14}
                    aria-hidden
                    className="shrink-0 text-brand-running"
                  />
                ) : null}
              </Button>
            )
          })}
        </div>
        {family === 'claude' && kind !== 'full-access' ? (
          <p className="mt-1 border-t border-brand-edge px-2 pt-1.5 text-meta text-brand-muted">
            {t`Claude asks to accept Bypass Permissions mode once at the terminal.`}
          </p>
        ) : null}
        {busy ? (
          <p className="mt-1 border-t border-brand-edge px-2 pt-1.5 text-meta text-status-waiting">
            {t`Switching interrupts the current turn and restarts the agent.`}
          </p>
        ) : null}
      </PopoverContent>
    </PopoverPrimitive.Root>
  )
}

/** monitor (a Monitor stream, agy's timer: no command runs) or shell */
const kindOf = (task: NonNullable<Detail['background']>[number]) =>
  task.tool === 'Monitor' || task.type === 'monitor' || task.type === 'timer'
    ? 'monitor'
    : 'shell'

/** one kind of background task: its count, the list upward on a tap */
function Background({
  kind,
  tasks,
}: {
  kind: 'shell' | 'monitor'
  tasks: NonNullable<Detail['background']>
}) {
  const { t } = useLingui()
  const count = tasks.length
  const label =
    kind === 'monitor'
      ? t`${count} monitors running`
      : t`${count} shells running`
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger
        data-tone="accent"
        data-testid={`status-${kind}`}
        aria-label={label}
        title={label}
        className={trigger}
      >
        {kind === 'monitor' ? (
          <Radio size={11} aria-hidden className="shrink-0" />
        ) : (
          <SquareTerminal size={11} aria-hidden className="shrink-0" />
        )}
        {`${kind} ${count}`}
      </PopoverPrimitive.Trigger>
      {/* upward, over the thread: opening it used to push the messages */}
      <PopoverContent
        side="top"
        sideOffset={6}
        className="w-[min(26rem,calc(100vw-2rem))] p-0"
      >
        <BackgroundTasks tasks={tasks} />
      </PopoverContent>
    </PopoverPrimitive.Root>
  )
}

export function SessionStatusBar({
  data,
  onVisibleUsage,
  onRun,
  permissionSwitching,
  busy,
}: {
  data?: Detail
  onVisibleUsage?: (ids: string) => void
  onRun?: (
    action: 'key' | 'session.restart',
    args: Record<string, unknown>,
  ) => Promise<boolean>
  permissionSwitching?: boolean
  busy?: boolean
}) {
  const { t } = useLingui()
  const onSwitchPermission = useSwitchPermission(Boolean(onRun), onRun)
  if (!data) return null
  const agent = data.agent && data.agent !== 'agent' ? data.agent : ''
  const family = agentFamily(agent)
  const model = modelName(data.usage?.model) || agent
  const effort = data.usage?.effort?.trim()
  const fast = data.usage?.fast_mode
  const mode = data.mode?.trim() || ''
  const metrics = usageMetrics(data.usage, data.account)
  const background = data.background ?? []
  const shells = background.filter((task) => kindOf(task) === 'shell')
  const monitors = background.filter((task) => kindOf(task) === 'monitor')
  const custom = Boolean(data.git)
  const hasAgentStatus =
    model || effort || fast || mode || background.length || metrics.length
  if (!hasAgentStatus && !custom) return null
  return (
    // Integer 24 px rows (`h-6` = 63.0 physical px at 2.625× DPR) with `gap-0`
    // keep ~4 px visual separation between the 20 px pills while snapping every
    // row boundary to exact physical pixels; `isolate` decouples stacking from
    // the blinking composer pill above.
    <div
      data-testid="session-statusbar"
      className="isolate mt-0.5 grid gap-0 md:mt-0"
    >
      {hasAgentStatus ? (
        // the agent: its model, execution mode, what runs in the background by kind
        <TagLine
          testId="statusbar-agent"
          maxLines={1}
          panelSide="top"
          onVisibleTags={onVisibleUsage}
        >
          {model ? (
            <SessionTag
              tone={AGENT_MARKS[family]?.tone ?? 'neutral'}
              leading={
                <span
                  aria-hidden
                  data-agent-mark={family}
                  className="grid size-3.5 shrink-0 place-items-center"
                >
                  <AgentBrandMark family={family} size={14} />
                </span>
              }
              mono
              hint={data.usage?.model ?? agent}
            >
              {model}
            </SessionTag>
          ) : null}
          {/* the mode switch and what runs in the background before effort /
              fast: one line on a phone folds its tail behind +N, and the
              shell count hid there (2026-12-11) */}
          {mode ? (
            <ModeTag
              mode={mode}
              family={family}
              busy={busy}
              switching={permissionSwitching}
              onSwitchPermission={onSwitchPermission}
            />
          ) : null}
          {shells.length ? <Background kind="shell" tasks={shells} /> : null}
          {monitors.length ? (
            <Background kind="monitor" tasks={monitors} />
          ) : null}
          {effort ? (
            <SessionTag
              icon={Brain}
              hint={t`Reasoning effort: ${effort}`}
              testId="status-effort"
            >
              {effort}
            </SessionTag>
          ) : null}
          {fast ? (
            <SessionTag
              icon={Zap}
              tone="accent"
              hint={t`Fast mode enabled`}
              testId="status-fast"
            >
              {t`Fast`}
            </SessionTag>
          ) : null}
          {metrics.map((metric) => (
            <UsageTag key={metric.id} metric={metric} usage={data.usage} />
          ))}
        </TagLine>
      ) : null}
      {custom ? (
        // Git changes remain actionable; branch and worktree are technical context.
        <TagLine
          testId="statusbar-custom"
          maxLines={1}
          panelSide="top"
          className="session-statusbar"
        >
          {data.git ? (
            <GitStatusButton id={data.id} git={data.git} fixed />
          ) : null}
        </TagLine>
      ) : null}
    </div>
  )
}
