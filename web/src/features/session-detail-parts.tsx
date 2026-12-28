// Presentational sub-sections of SessionDetail, kept separate so
// console-sessions.tsx stays focused on state wiring.
import { useLingui } from '@lingui/react/macro'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { Link } from '@tanstack/react-router'
import { useEffect, useMemo } from 'react'
import type { RefObject } from 'react'

import { cn } from '#/lib/utils'
import { ThreadPagingBar } from './chat-controls'
import { StickyPrompt } from './chat-sticky'
import { ChatThread } from './chat-thread'
import type { Message } from './chat-thread'
import { ErrorLine } from './session-composer'
import {
  SessionInputUnavailable,
  SessionStaleNotice,
} from './session-detail-notices'
import type { Detail } from './session-detail-types'
import { PromptPanels } from './session-elicitation'
import type { PromptResolveFn } from './session-elicitation'
import { EmptySession } from './session-empty'
import { forgetHandoffPrompt, handoffPrompt } from './session-handoff-prompt'
import type { mergeOutboxPending, useSessionWrites } from './session-send'
import { SessionSpawnProposal } from './session-spawn-card'
import { SessionSteps } from './session-steps'
import { SessionSubagents } from './session-subagents'

const activityOf = (data?: Detail) => ({
  since: data?.turn_started,
  compactSince: data?.compact_started,
  tokens: data?.turn_output,
  quietSince: data?.quiet_since,
  rate: data?.token_rate?.tok_per_s,
  rateEstimated: data?.token_rate?.source === 'transcript',
})

const toBackground = (
  data: Detail | undefined,
  approved: boolean,
  run: (action: 'key', args: Record<string, unknown>) => Promise<boolean>,
) =>
  data?.agent === 'claude' && approved
    ? () => run('key', { key: 'C-b' })
    : undefined

export function SessionComposerNotices({
  stale,
  staleAt,
  detailError,
  data,
  retryIn,
  readOnly,
  error,
  blocked,
  deviceState,
  locale,
}: {
  stale: boolean
  staleAt: string
  detailError: Error | null
  data: Detail | undefined
  retryIn: number
  readOnly: boolean
  error: string
  blocked: string
  deviceState: string
  locale: 'en' | 'zh'
}) {
  const { t } = useLingui()
  const deferredError = data?.deferred_error
  return (
    <>
      {stale && data ? (
        <SessionStaleNotice staleAt={staleAt} message={detailError?.message} />
      ) : null}
      <SessionSteps steps={data?.steps} waiting={data?.status === 'waiting'} />
      <SessionSubagents agents={data?.subagents} family={data?.agent} />
      {deferredError ? (
        <ErrorLine
          message={t`Pending messages unavailable: ${deferredError}`}
        />
      ) : null}
      {readOnly ? (
        <SessionInputUnavailable
          resumable={data?.can_recover === true && deviceState === 'approved'}
          gone={data?.checkout_gone === true}
          dormant={data?.dormant === true}
          dormantReason={data?.dormant_reason}
        />
      ) : null}
      {data?.interrupt_pending ? (
        <p role="status" className="text-meta text-brand-muted">
          {t`Sending interrupt…`}
        </p>
      ) : data?.interrupted ? (
        <p role="status" className="text-meta text-brand-muted">
          {t`Turn interrupted`}
        </p>
      ) : null}
      {retryIn && !readOnly ? (
        <p role="status" className="text-meta text-brand-muted">
          {t`Someone just used the desk; sending in ${retryIn}s…`}
        </p>
      ) : error ? (
        <ErrorLine message={error} />
      ) : blocked && !readOnly ? (
        <p className="text-meta text-brand-muted">
          {blocked}{' '}
          {deviceState !== 'approved' ? (
            <Link
              to="/{-$locale}/console/me/$page"
              params={{
                locale: locale === 'en' ? undefined : locale,
                page: 'writing',
              }}
              className="text-status-running"
            >
              {t`Open settings`}
            </Link>
          ) : null}
        </p>
      ) : null}
    </>
  )
}

export function SessionThreadBody({
  id,
  wide,
  data,
  detailError,
  messages,
  pending,
  mergedPending,
  start,
  total,
  shown,
  busy,
  syncing,
  readOnly,
  sending,
  approved,
  end,
  followPinned,
  pagingIn,
  atCompaction,
  autoFailed,
  onLoadManual,
  pendingProps,
  onRun,
  onResolvePrompt,
}: {
  id: string
  wide: boolean
  data: Detail | undefined
  detailError: Error | null
  messages: Array<Message>
  pending: Array<unknown>
  mergedPending: ReturnType<typeof mergeOutboxPending>
  start: number
  total: number
  shown: number
  busy: boolean
  syncing: boolean
  readOnly: boolean
  sending: boolean
  approved: boolean
  end: RefObject<HTMLDivElement | null>
  followPinned: boolean
  pagingIn: boolean
  atCompaction: boolean
  autoFailed: boolean
  onLoadManual: () => void
  pendingProps: ReturnType<ReturnType<typeof useSessionWrites>['pendingProps']>
  onRun: (
    action: 'key' | 'session.restart',
    args: Record<string, unknown>,
  ) => Promise<boolean>
  onResolvePrompt?: PromptResolveFn
}) {
  const handoff = handoffPrompt(id)
  useEffect(() => {
    if (handoff && messages.length) forgetHandoffPrompt(id)
  }, [handoff, id, messages.length])
  const usingHandoff = !messages.length && !pending.length && Boolean(handoff)
  const handoffMessages = useMemo<Array<Message>>(
    () => (usingHandoff ? [{ role: 'user', text: handoff }] : []),
    [usingHandoff, handoff],
  )
  return (
    <div
      data-testid="session-thread-scroll"
      className={cn(
        'max-md:contents md:min-h-0 md:min-w-0 md:overflow-x-hidden md:overscroll-contain',
        wide && 'overflow-y-auto',
      )}
    >
      <div
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2 md:min-h-full md:px-[var(--page-x)] md:py-3"
        aria-live="polite"
      >
        {detailError && !data ? (
          <p role="status" className="deck-notice">
            <NoticeIcon tone="warning" />
            <span className="min-w-0 break-words">{detailError.message}</span>
          </p>
        ) : null}
        {messages.length || pending.length || usingHandoff ? (
          <>
            {messages.length ? (
              <StickyPrompt
                end={end}
                messages={messages}
                start={start}
                following={followPinned}
              />
            ) : null}
            <ThreadPagingBar
              total={total}
              shown={shown}
              start={start}
              pagingIn={pagingIn}
              atCompaction={atCompaction}
              autoFailed={autoFailed}
              onLoadEarlier={onLoadManual}
            />
            <ChatThread
              messages={usingHandoff ? handoffMessages : messages}
              start={usingHandoff ? 0 : start}
              busy={busy}
              activity={busy ? activityOf(data) : undefined}
              {...pendingProps}
              pending={mergedPending}
              status={data?.status}
              statusTs={data?.ts}
              interrupted={data?.interrupted}
              background={data?.background}
              onBackground={toBackground(data, approved, onRun)}
              sessionId={id}
              syncing={syncing}
              streaming={
                busy || data?.streaming?.final ? data?.streaming : undefined
              }
            />
          </>
        ) : data ? (
          <EmptySession data={data} />
        ) : null}
        <PromptPanels
          data={data}
          sending={sending}
          canWrite={!readOnly && approved}
          onKey={(key) =>
            onRun('key', typeof key === 'string' ? { key } : { steps: key })
          }
          onResolve={onResolvePrompt}
        />
        <SessionSpawnProposal id={id} canWrite={approved} />
        <div ref={end} />
      </div>
    </div>
  )
}

export function composerCommands(
  agent: string | undefined,
  send: (message: {
    text: string
    attachments: Array<string>
    note: string
  }) => Promise<boolean>,
  resume: () => void,
) {
  if (agent !== 'claude' && agent !== 'agy') return undefined
  return {
    send: (text: string) => void send({ text, attachments: [], note: '' }),
    resume,
  }
}

export function useComposerSubmit({
  canSendNow,
  composer,
  followJump,
  setError,
}: {
  canSendNow: boolean
  composer: { ready: boolean; submit: () => Promise<void> }
  followJump: () => void
  setError: (msg: string) => void
}) {
  return (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSendNow) return
    setError('')
    if (composer.ready) followJump()
    composer.submit().catch((e: unknown) => setError((e as Error).message))
  }
}
