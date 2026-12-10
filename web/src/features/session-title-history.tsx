// 会话任务轨迹: chronological history of title changes recorded by the host's
// background auto-titler and manual /rename, shown newest-first in SessionInfo
// and expandable in 我的 › 自动标题. Each goal lists the steps (二级标题)
// worked on under it, newest first; collapsed, a goal shows its last few. A manual name (Claude /rename, one
// inherited across /clear, or a web rename) offers 恢复自动标题 here, and any
// session offers 重新命名 (session-retitle.tsx): candidates from recent work.
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { SectionHeading } from '#/components/ui/section-heading'
import { copyText } from '#/lib/clipboard'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import type { TitleHistoryItem } from './console-sessions'
import { SessionRetitle } from './session-retitle'

const STEP_LIMIT = 3

const PROVIDER_LABELS: Record<string, string> = {
  grok: 'Grok',
  claude: 'Claude',
  codex: 'Codex',
}

function formatHistoryTime(ms: number) {
  if (!ms) return ''
  const d = new Date(ms)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return d.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function TitleHistoryTimeline({
  history,
  defaultLimit = 4,
  compact = false,
  testId = 'session-title-history',
  subtitle,
}: {
  history: Array<TitleHistoryItem>
  defaultLimit?: number
  compact?: boolean
  testId?: string
  /** the session's current step: marks it 当前 even after a return to it */
  subtitle?: string
}) {
  const { t } = useLingui()
  const [expanded, setExpanded] = useState(false)
  if (history.length === 0) return null

  const ordered = [...history].reverse()
  const total = ordered.length
  const visible = expanded ? ordered : ordered.slice(0, defaultLimit)
  const stepsHidden = visible.some(
    (item) => (item.steps?.length ?? 0) > STEP_LIMIT,
  )
  const hasMore = total > defaultLimit || stepsHidden

  const copyTitle = (title: string) => {
    void copyText(title).then(() => {
      const shown = title.length > 40 ? `${title.slice(0, 39)}…` : title
      toast(t`Copied: ${shown}`)
    })
  }

  return (
    <div
      data-testid={testId}
      className={
        compact
          ? 'grid gap-1.5 pt-2'
          : 'grid gap-1.5 rounded-card bg-brand-surface px-3 py-2.5'
      }
    >
      <ol className="relative grid gap-2.5 pl-4">
        {visible.map((item, idx) => {
          const isCurrent = idx === 0 && !item.ended_at
          const isLast = idx === visible.length - 1
          const provider = item.provider
            ? (PROVIDER_LABELS[item.provider] ?? item.provider)
            : ''
          const sourceText =
            item.source === 'manual'
              ? t`Manual`
              : item.source === 'guided'
                ? t`Picked`
                : item.source === 'native'
                  ? t`Native`
                  : provider
                    ? t`Auto · ${provider}`
                    : t`Auto`
          const turns = item.user_turns
          const metaParts = [
            formatHistoryTime(item.at),
            isCurrent ? t`Current` : '',
            turns ? t`Turn ${turns}` : '',
            sourceText,
          ].filter(Boolean)

          return (
            <li
              key={`${item.at}-${idx}`}
              className="relative grid min-w-0 gap-0.5"
            >
              {!isLast ? (
                <span
                  aria-hidden
                  className="absolute top-3 -bottom-3 -left-[11px] w-px bg-brand-edge"
                />
              ) : null}
              <span
                aria-hidden
                className={
                  isCurrent
                    ? 'absolute top-1.5 -left-[14px] h-[7px] w-[7px] rounded-full bg-brand-accent ring-2 ring-brand-accent/25'
                    : 'absolute top-1.5 -left-[13.5px] h-1.5 w-1.5 rounded-full bg-brand-label/50'
                }
              />
              <Button
                type="button"
                variant="plain"
                size="none"
                title={t`Copy value`}
                onClick={() => copyTitle(item.title)}
                className={
                  isCurrent
                    ? 'text-left text-caption leading-snug font-medium break-words text-brand-text hover:underline'
                    : 'text-left text-caption leading-snug font-normal break-words text-brand-muted hover:text-brand-text hover:underline'
                }
              >
                {item.title}
              </Button>
              <span className="text-meta text-brand-label tabular-nums">
                {metaParts.join(' · ')}
              </span>
              <TitleSteps
                steps={item.steps}
                current={isCurrent}
                currentStep={subtitle}
                expanded={expanded}
              />
            </li>
          )
        })}
      </ol>
      {hasMore ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          className="justify-self-start px-1.5 text-meta text-brand-muted"
        >
          {expanded ? (
            <>
              <ChevronUp size={13} aria-hidden />
              {t`Show fewer`}
            </>
          ) : total > defaultLimit ? (
            <>
              <ChevronDown size={13} aria-hidden />
              {t`Show all ${total} tasks`}
            </>
          ) : (
            <>
              <ChevronDown size={13} aria-hidden />
              {t`Show all steps`}
            </>
          )}
        </Button>
      ) : null}
    </div>
  )
}

/** the steps (二级标题) recorded under one goal, newest first */
function TitleSteps({
  steps,
  current,
  currentStep,
  expanded,
}: {
  steps?: TitleHistoryItem['steps']
  current: boolean
  currentStep?: string
  expanded: boolean
}) {
  const { t } = useLingui()
  if (!steps?.length) return null
  const ordered = [...steps].reverse()
  const shown = expanded ? ordered : ordered.slice(0, STEP_LIMIT)
  const more = ordered.length - shown.length
  const nowIdx = Math.max(
    0,
    ordered.findIndex((step) => step.title === currentStep),
  )
  return (
    <ol data-testid="title-history-steps" className="mt-0.5 grid gap-0.5">
      {shown.map((step, idx) => {
        const now = current && idx === nowIdx
        return (
          <li
            key={`${step.at}-${idx}`}
            className="flex min-w-0 items-baseline gap-1.5 text-meta leading-snug"
          >
            <span aria-hidden className="shrink-0 text-brand-label">
              {idx === shown.length - 1 && more === 0 ? '└' : '├'}
            </span>
            <span
              className={
                now
                  ? 'min-w-0 break-words text-brand-text'
                  : 'min-w-0 break-words text-brand-muted'
              }
            >
              {step.title}
            </span>
            <span className="shrink-0 text-brand-label tabular-nums">
              {[formatHistoryTime(step.at), now ? t`Current` : '']
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        )
      })}
      {more > 0 ? (
        <li className="flex gap-1.5 text-meta text-brand-label">
          <span aria-hidden>└</span>
          {t`${more} earlier steps`}
        </li>
      ) : null}
    </ol>
  )
}

/** Hands a manual name back to the host's auto-titler, which regenerates now. */
export function RestoreAutoTitle({
  sessionId,
  sample = false,
}: {
  sessionId: string
  /** 交互调试: no host write */
  sample?: boolean
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const restore = useMutation({
    mutationFn: async () => {
      trace('session-title', { action: 'restore-auto', sample })
      if (sample) return
      await hostWrite('session.autotitle.update', {
        op: 'unlock',
        session_id: sessionId,
      })
    },
    onSuccess: () => {
      toast(t`Auto-titling restored; generating a title…`)
      void client.invalidateQueries({ queryKey: ['remote'] })
      // the new title lands after one CLI call (a few seconds)
      window.setTimeout(() => {
        void client.invalidateQueries({ queryKey: ['remote'] })
      }, 6_000)
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err))
    },
  })
  return (
    <div
      data-testid="restore-auto-title"
      className="flex items-center gap-3 rounded-card bg-brand-surface px-3 py-2.5"
    >
      <p className="min-w-0 flex-1 text-meta text-brand-label">
        {t`This title was set by hand, so auto-titling leaves it alone.`}
      </p>
      <Button
        type="button"
        variant="link"
        size="none"
        data-testid="restore-auto-title-button"
        disabled={restore.isPending}
        onClick={() => restore.mutate()}
        className="inline-flex min-h-8 shrink-0 items-center gap-1 text-meta disabled:opacity-50"
      >
        <Sparkles size={14} aria-hidden />
        {t`Restore auto title`}
      </Button>
    </div>
  )
}

export function SessionTitleHistorySection({
  history,
  sessionId,
  manual = false,
  sample = false,
  subtitle,
}: {
  history?: Array<TitleHistoryItem>
  /** the current step (二级标题) */
  subtitle?: string
  sessionId?: string
  /** the current title is a manual name (meta `title_source`) */
  manual?: boolean
  sample?: boolean
}) {
  const { t } = useLingui()
  const count = history?.length ?? 0
  const restore = manual && sessionId
  if (count === 0 && !sessionId) return null
  return (
    <section className="grid gap-1">
      <SectionHeading className="bg-brand-deck">
        {t`Task history (${count})`}
      </SectionHeading>
      {restore ? (
        <RestoreAutoTitle sessionId={sessionId} sample={sample} />
      ) : null}
      {sessionId ? (
        <SessionRetitle sessionId={sessionId} sample={sample} />
      ) : null}
      {history && count > 0 ? (
        <TitleHistoryTimeline
          history={history}
          defaultLimit={4}
          subtitle={subtitle}
        />
      ) : null}
    </section>
  )
}
