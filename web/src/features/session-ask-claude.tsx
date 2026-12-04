// Claude's AskUserQuestion on the phone (host agent_claude_ask.go). Inside
// SessionDetail (onResolve provided), tapping an option advances steps or
// dismisses the card at 0ms while queuing keys serially; standalone demos keep
// usePromptAction's loading → waiting flow.
import { useLingui } from '@lingui/react/macro'
import { Fragment, useState } from 'react'

import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { Input } from '#/components/ui/input'
import { createSerialQueue } from '#/lib/optimistic-state'
import { cn } from '#/lib/utils'
import {
  PromptActionStatus,
  promptButtonClass,
  usePromptAction,
} from './prompt-action-state'
import type { PromptPending } from './prompt-action-state'
import {
  claudeAskMultiDoneKeys,
  claudeAskTypeDigit,
  claudeAskTypedDoneKeys,
  sendClaudeAskKeys,
  sendClaudeAskPick,
  settle,
} from './claude-ask-keys'
import { SessionElicitation } from './session-elicitation'
import type { Elicitation, PromptResolveFn } from './session-elicitation'

/**
 * a key into the agent pane; text = the answer for the "Type something"
 * row, hold = paste it without Enter (multi-select)
 */
type AskKeyFn = (
  key: string,
  text?: string,
  hold?: boolean,
) => Promise<unknown> | void

const KEY_DIGITS = 4 // the host key allowlist: 1–4 (AskUserQuestion has ≤ 4)
const claudeAskQueue = createSerialQueue()

function useClaudeAskState({
  elicitation,
  onKey,
  hostPromptKey,
  onResolve,
}: {
  elicitation: Elicitation
  onKey: AskKeyFn
  hostPromptKey?: string
  onResolve?: PromptResolveFn
}) {
  const questions = elicitation.questions
  const askId = elicitation.tool_call_id ?? ''
  const optimistic = Boolean(onResolve)
  const queueKey = `claude-ask:${hostPromptKey ?? askId}`
  const [picked, setPicked] = useState<{ id: string; labels: Array<string> }>({
    id: askId,
    labels: [],
  })
  const [multiPicked, setMultiPicked] = useState<{
    id: string
    byStep: Record<number, Array<number>>
  }>({ id: askId, byStep: {} })
  const labels = picked.id === askId ? picked.labels : []
  const review =
    Boolean(elicitation.review) ||
    (questions.length > 1 && labels.length >= questions.length)
  const step = Math.min(labels.length, questions.length - 1)
  const current = questions.at(step)
  const multiByStep = multiPicked.id === askId ? multiPicked.byStep : {}
  const multiChecked = multiByStep[step] ?? []
  const total = questions.length
  const promptKey = `${askId}:${step}:${review ? 'review' : 'ask'}`
  const { pending, run } = usePromptAction(promptKey)

  const enqueueKey = (key: string) =>
    claudeAskQueue.enqueue(queueKey, async () => (await onKey(key)) !== false)
  const typeDigit = claudeAskTypeDigit(current)
  // the host sends the row's digit and pastes the text (+ Enter on a
  // single-select list); a multi-select question then finishes with keys
  const sendTyped = async (text: string) => {
    const hold = Boolean(current?.multi_select)
    if ((await onKey(String(typeDigit), text, hold)) === false) return false
    const done = claudeAskTypedDoneKeys(current, total)
    if (!done.length) return true
    await settle()
    return sendClaudeAskKeys(done, onKey)
  }
  const sendAnswer = (index: number, text?: string) =>
    text ? sendTyped(text) : sendClaudeAskPick(current, index, onKey)
  const enqueuePick = (index: number, text?: string) =>
    claudeAskQueue.enqueue(queueKey, () => sendAnswer(index, text))

  const sendMultiDone = () =>
    sendClaudeAskKeys(claudeAskMultiDoneKeys(total), onKey)
  const enqueueMultiDone = () => claudeAskQueue.enqueue(queueKey, sendMultiDone)

  /** text: a typed answer for the "Type something" row (index unused) */
  const pick = async (index: number, label: string, text?: string) => {
    const stayWaiting = total <= 1
    if (optimistic && onResolve) {
      if (stayWaiting) {
        await onResolve({
          kind: 'prompt-submit',
          promptKey: hostPromptKey ?? askId,
          execute: async () => (await enqueuePick(index, text)).ok,
        })
        return
      }
      const prevLabels = labels
      setPicked({ id: askId, labels: [...prevLabels, label] })
      const res = await enqueuePick(index, text)
      if (!res.ok && !res.aborted) setPicked({ id: askId, labels: prevLabels })
      return
    }
    const ok = await run(
      text ? 'type' : `opt-${index}`,
      () => sendAnswer(index, text),
      { stayWaiting },
    )
    if (ok && !stayWaiting) setPicked({ id: askId, labels: [...labels, label] })
  }

  const toggleMulti = async (oi: number) => {
    if (optimistic) {
      const prev = multiChecked
      const next = prev.includes(oi)
        ? prev.filter((item) => item !== oi)
        : [...prev, oi]
      setMultiPicked({ id: askId, byStep: { ...multiByStep, [step]: next } })
      const res = await enqueueKey(String(oi + 1))
      if (!res.ok && !res.aborted) {
        setMultiPicked((cur) => ({
          id: askId,
          byStep: { ...(cur.id === askId ? cur.byStep : {}), [step]: prev },
        }))
      }
      return
    }
    await run(`opt-${oi}`, () => onKey(String(oi + 1)), {
      kind: 'toggle',
      stayWaiting: false,
    })
  }

  const submitMulti = async () => {
    const stayWaiting = total <= 1
    if (optimistic && onResolve) {
      if (stayWaiting) {
        await onResolve({
          kind: 'prompt-submit',
          promptKey: hostPromptKey ?? askId,
          execute: async () => (await enqueueMultiDone()).ok,
        })
        return
      }
      const prevLabels = labels
      setPicked({ id: askId, labels: [...prevLabels, '✓'] })
      const res = await enqueueMultiDone()
      if (!res.ok && !res.aborted) setPicked({ id: askId, labels: prevLabels })
      return
    }
    const ok = await run('enter', () => sendMultiDone(), { stayWaiting })
    if (ok && !stayWaiting) setPicked({ id: askId, labels: [...labels, '✓'] })
  }

  const submitReview = () => {
    if (optimistic && onResolve) {
      void onResolve({
        kind: 'prompt-submit',
        promptKey: hostPromptKey ?? askId,
        execute: async () => (await enqueueKey('Enter')).ok,
      })
      return
    }
    void run('submit', () => onKey('Enter'))
  }

  const cancelAsk = () => {
    if (optimistic && onResolve) {
      claudeAskQueue.abort(queueKey)
      setPicked({ id: askId, labels: [] })
      void onResolve({
        kind: 'prompt-cancel',
        promptKey: hostPromptKey ?? askId,
        execute: async () => (await onKey('Escape')) !== false,
      })
      return
    }
    void (async () => {
      const ok = await run('cancel', () => onKey('Escape'), { kind: 'cancel' })
      if (ok) setPicked({ id: askId, labels: [] })
    })()
  }

  return {
    questions,
    labels,
    review,
    step,
    current,
    typeDigit,
    multiChecked,
    total,
    pending,
    pick,
    toggleMulti,
    submitMulti,
    submitReview,
    cancelAsk,
  }
}

// box-drawing (U+2500–257F) or block elements (U+2580–259F)
const DIAGRAM_CHARS = /[\u2500-\u259f]/
function isDiagram(text: string) {
  return DIAGRAM_CHARS.test(text)
}

export function ClaudeAsk({
  elicitation,
  screen,
  disabled,
  onKey,
  promptKey: hostPromptKey,
  onResolve,
}: {
  elicitation: Elicitation
  screen?: string
  disabled: boolean
  onKey: (key: string) => Promise<unknown> | void
  promptKey?: string
  onResolve?: PromptResolveFn
}) {
  const { t } = useLingui()
  const {
    questions,
    labels,
    review,
    step,
    current,
    typeDigit,
    multiChecked,
    total,
    pending,
    pick,
    toggleMulti,
    submitMulti,
    submitReview,
    cancelAsk,
  } = useClaudeAskState({ elicitation, onKey, hostPromptKey, onResolve })
  const number = step + 1

  return (
    <div
      className={cn(
        'grid gap-3 rounded-panel border border-brand-waiting/40 bg-brand-waiting/10 p-3',
        pending && 'pointer-events-none',
      )}
      data-testid="session-ask"
      data-write
      aria-busy={Boolean(pending)}
    >
      <p className="text-body font-medium">
        {total > 1 && !review
          ? t`The agent is asking you (question ${number} of ${total})`
          : t`The agent is asking you`}
      </p>
      {labels.length ? (
        <ul className="grid gap-1 text-caption">
          {labels.map((label, i) => (
            <li
              key={`${i}-${label}`}
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-2"
            >
              <span className="text-brand-label">
                {questions[i]?.header || questions[i]?.question}
              </span>
              <span className="font-medium break-words">{label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {review ? (
        <div className="grid gap-2">
          <p className="text-body leading-snug">
            {t`All questions answered. The agent waits until you submit.`}
          </p>
          <Button
            variant="solid"
            type="button"
            disabled={disabled || Boolean(pending)}
            onClick={submitReview}
            data-testid="ask-submit"
            className={cn(
              'flex min-h-12 items-center justify-center px-3 text-body disabled:opacity-40',
              promptButtonClass(pending, 'submit', 'solid'),
            )}
          >
            {t`Submit answers`}
          </Button>
        </div>
      ) : current ? (
        <div className="grid gap-2">
          <p className="text-body leading-snug font-semibold">
            {current.question}
          </p>
          {current.multi_select ? (
            <p className="text-meta text-brand-label">
              {t`Multiple choice: each tap toggles an option; check the screen below, then press Enter.`}
            </p>
          ) : null}
          {current.options.slice(0, KEY_DIGITS).map((opt, oi) => {
            const isChecked = current.multi_select && multiChecked.includes(oi)
            const preview = opt.preview?.trim()
            return (
              <Fragment key={`${oi}-${opt.label}`}>
                <Button
                  variant="key"
                  type="button"
                  disabled={disabled || Boolean(pending)}
                  aria-pressed={current.multi_select ? isChecked : undefined}
                  onClick={() =>
                    current.multi_select
                      ? void toggleMulti(oi)
                      : void pick(oi, opt.label)
                  }
                  className={cn(
                    'grid min-h-12 gap-0.5 px-3 py-2.5 text-left disabled:opacity-40',
                    isChecked && 'border-brand-running bg-brand-running/10',
                    promptButtonClass(pending, `opt-${oi}`),
                  )}
                >
                  <span className="text-body font-medium">
                    {isChecked ? '✓ ' : ''}
                    {oi + 1}. {opt.label}
                  </span>
                  {opt.description ? (
                    <span className="text-caption text-brand-muted">
                      {opt.description}
                    </span>
                  ) : null}
                </Button>
                {preview ? (
                  // the TUI draws this on the right of the list; on a phone
                  // it sits under its option (questions say "the version on the right")
                  <pre
                    data-testid="ask-option-preview"
                    className={cn(
                      '-mt-1 max-h-48 min-w-0 max-w-full overflow-auto rounded-control bg-brand-surface px-3 py-2 font-mono text-meta leading-snug text-brand-muted',
                      // a box-drawn mockup only reads with its lines intact:
                      // scroll sideways; a prose draft wraps
                      isDiagram(preview)
                        ? 'whitespace-pre'
                        : '[overflow-wrap:anywhere] whitespace-pre-wrap',
                    )}
                  >
                    {preview}
                  </pre>
                ) : null}
              </Fragment>
            )
          })}
          {typeDigit ? (
            <AskTypedAnswer
              // a fresh field per question
              key={`${step}:${current.question}`}
              digit={typeDigit}
              disabled={disabled || Boolean(pending)}
              pending={pending}
              onSubmit={(text) =>
                void pick(
                  -1,
                  current.multi_select
                    ? [
                        ...multiChecked.map((i) => current.options[i]?.label),
                        text,
                      ].join(', ')
                    : text,
                  text,
                )
              }
            />
          ) : null}
          {current.multi_select ? (
            <Button
              variant="key"
              type="button"
              disabled={disabled || Boolean(pending)}
              onClick={() => void submitMulti()}
              className={cn(
                'flex min-h-11 items-center justify-center px-3 text-body disabled:opacity-40',
                promptButtonClass(pending, 'enter'),
              )}
            >
              {t`Enter`}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="key"
          type="button"
          disabled={disabled || Boolean(pending)}
          onClick={cancelAsk}
          className={cn(
            'flex min-h-11 items-center justify-center px-3 text-body disabled:opacity-40',
            promptButtonClass(pending, 'cancel'),
          )}
        >
          {t`Cancel (Esc)`}
        </Button>
      </div>
      <PromptActionStatus
        pending={pending}
        idle={
          !review && !current?.multi_select
            ? t`Tap an option to send its number into the agent pane.`
            : undefined
        }
        sendingText={t`Submitting your answer…`}
        waitingText={t`Answer sent; waiting for the agent to continue…`}
      />
      {screen ? (
        <Disclosure
          triggerClassName="min-h-9 text-meta font-normal text-brand-label"
          title={t`What the terminal shows`}
        >
          <pre className="max-h-48 overflow-auto font-mono text-meta leading-snug text-brand-muted">
            {screen.split('\n').slice(-16).join('\n')}
          </pre>
        </Disclosure>
      ) : null}
    </div>
  )
}

/** Claude's "Type something" row: an answer in the user's own words */
function AskTypedAnswer({
  digit,
  disabled,
  pending,
  onSubmit,
}: {
  digit: number
  disabled: boolean
  pending: PromptPending | null
  onSubmit: (text: string) => void
}) {
  const { t } = useLingui()
  const [text, setText] = useState('')
  const answer = text.trim()
  return (
    <form
      className="flex items-center gap-2"
      data-testid="ask-typed"
      onSubmit={(event) => {
        event.preventDefault()
        if (answer && !disabled) onSubmit(answer)
      }}
    >
      <Input
        variant="field"
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        placeholder={t`${digit}. Type your own answer…`}
        aria-label={t`Your own answer`}
        enterKeyHint="send"
        maxLength={2000}
        className="min-w-0 flex-1"
      />
      <Button
        variant="key"
        type="submit"
        disabled={disabled || !answer}
        className={cn(
          'flex min-h-11 shrink-0 items-center justify-center px-3 text-body disabled:opacity-40',
          promptButtonClass(pending, 'type'),
        )}
      >
        {t`Send`}
      </Button>
    </form>
  )
}

/** the agent's question card: Claude's step by step, Grok / Agy's dialog */
export function AskCard({
  agent,
  elicitation,
  screen,
  disabled,
  sendKey,
  promptKey,
  onResolve,
}: {
  agent?: string
  elicitation: Elicitation
  screen?: string
  disabled: boolean
  sendKey: (key: string, text?: string, hold?: boolean) => Promise<unknown>
  promptKey?: string
  onResolve?: PromptResolveFn
}) {
  if (agent === 'claude')
    return (
      <ClaudeAsk
        elicitation={elicitation}
        screen={screen}
        disabled={disabled}
        onKey={sendKey}
        promptKey={promptKey}
        onResolve={onResolve}
      />
    )
  return (
    <SessionElicitation
      agent={agent}
      elicitation={elicitation}
      screen={screen}
      disabled={disabled}
      sendKey={sendKey}
      promptKey={promptKey}
      onResolve={onResolve}
    />
  )
}
