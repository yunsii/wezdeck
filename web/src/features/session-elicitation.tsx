// What the agent waits on, routed to its card: questions (session-ask.tsx,
// every agent), permission prompts, plan review and generic keys. Inside
// SessionDetail (onResolve provided) a card leaves at 0 ms while its keys
// queue; standalone demos (/console/me/interactions) keep usePromptAction's
// loading → waiting flow.
import { promptFingerprint } from '#/lib/optimistic-state'
import { cn } from '#/lib/utils'
import { AskCard } from './session-ask'
import type { AskStep } from './ask-keys'
import type { Detail } from './console-sessions'
import { PermissionCard } from './session-permission'
import { SessionPermissionKeys, SessionPlanReview } from './session-plan-keys'

export { SessionPermissionKeys, SessionPlanReview }

export type PromptResolveFn = (opts: {
  kind: 'prompt-submit' | 'prompt-cancel'
  promptKey: string
  execute: () => Promise<boolean>
}) => Promise<boolean>

export type ElicitOption = {
  label: string
  description?: string
  /** Claude: the option's side panel (a draft, a mockup) */
  preview?: string
}
export type ElicitQuestion = {
  header?: string
  question: string
  options: Array<ElicitOption>
  multi_select?: boolean
  /** Claude: an option has a preview — a digit moves, Enter picks */
  has_preview?: boolean
}
export type Elicitation = {
  tool_call_id?: string
  questions: Array<ElicitQuestion>
  /** Agy: 1-based active question read from the pane ("Question X/Y:") */
  current_step?: number
  /** Claude: all answered, the TUI waits on its "Submit answers" page */
  review?: boolean
}

/** True when PromptPanels renders an interactive confirmation / question / plan card. */
export function hasPromptPanel(data?: Detail): boolean {
  if (!data) return false
  const waiting = data.status === 'waiting' || Boolean(data.waiting_kind)
  const asking = Boolean(waiting && data.elicitation?.questions.length)
  const planReview = Boolean(waiting && data.plan?.awaiting_approval)
  return (
    asking ||
    planReview ||
    Boolean(data.permission) ||
    Boolean(data.waiting_kind)
  )
}

export function PromptPanels({
  data,
  sending,
  canWrite,
  onKey,
  onResolve,
}: {
  data?: Detail
  sending: boolean
  canWrite: boolean
  /** a key, or (Claude AskUserQuestion) a whole answer's steps */
  onKey: (key: string | Array<AskStep>) => Promise<unknown>
  onResolve?: PromptResolveFn
}) {
  const waiting = data?.status === 'waiting' || Boolean(data?.waiting_kind)
  const elicitation = waiting ? data?.elicitation : undefined
  const asking = Boolean(elicitation && elicitation.questions.length > 0)
  const planReview = waiting && Boolean(data?.plan?.awaiting_approval)
  const fingerprint = promptFingerprint(data)
  return (
    <div
      aria-busy={sending}
      className={cn('contents', sending && 'pointer-events-none')}
    >
      {data && asking && elicitation ? (
        <AskCard
          agent={data.agent}
          elicitation={elicitation}
          screen={data.screen}
          disabled={!canWrite}
          sendKey={onKey}
          promptKey={fingerprint}
          onResolve={onResolve}
        />
      ) : null}
      {!asking && planReview ? (
        <SessionPlanReview
          excerpt={data?.plan?.excerpt}
          awaitingApproval
          disabled={!canWrite}
          onKey={onKey}
          promptKey={fingerprint}
          onResolve={onResolve}
        />
      ) : null}
      {data?.permission && !asking && !planReview ? (
        <PermissionCard
          agent={data.agent}
          call={data.permission}
          screen={data.screen}
          disabled={!canWrite}
          onKey={onKey}
          promptKey={fingerprint}
          onResolve={onResolve}
        />
      ) : data?.waiting_kind && !asking && !planReview ? (
        <SessionPermissionKeys
          screen={data.screen}
          disabled={!canWrite}
          onKey={onKey}
          promptKey={fingerprint}
          onResolve={onResolve}
        />
      ) : null}
    </div>
  )
}
