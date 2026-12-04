// Claude's AskUserQuestion on the phone (host agent_claude_ask.go). The card
// is a local form (claude-ask-form.ts): taps pick, typed text fills the
// "Type something" row (or a preview's note), and Submit sends the whole
// answer as one key plan — inside SessionDetail (onResolve) the card leaves
// at 0 ms while the plan plays; standalone demos keep usePromptAction's
// loading → waiting flow.
import { useLingui } from '@lingui/react/macro'
import { Fragment } from 'react'

import { Button } from '#/components/ui/button'
import { Disclosure } from '#/components/ui/disclosure'
import { Input } from '#/components/ui/input'
import { cn } from '#/lib/utils'
import { PromptActionStatus, promptButtonClass } from './prompt-action-state'
import type { PromptPending } from './prompt-action-state'
import { askAnswerLabel, typeSomethingDigit } from './claude-ask-keys'
import { useClaudeAskForm } from './claude-ask-form'
import type { AskSendFn } from './claude-ask-form'
import { SessionElicitation } from './session-elicitation'
import type {
  ElicitOption,
  Elicitation,
  PromptResolveFn,
} from './session-elicitation'

const KEY_DIGITS = 4 // AskUserQuestion has ≤ 4 options; 5 = Type something

// box-drawing (U+2500–257F) or block elements (U+2580–259F)
const DIAGRAM_CHARS = /[─-▟]/
function isDiagram(text: string) {
  return DIAGRAM_CHARS.test(text)
}

const cardButton =
  'flex min-h-11 items-center justify-center px-3 text-body disabled:opacity-40'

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
  onKey: AskSendFn
  promptKey?: string
  onResolve?: PromptResolveFn
}) {
  const { t } = useLingui()
  const form = useClaudeAskForm({
    elicitation,
    send: onKey,
    hostPromptKey,
    onResolve,
  })
  const { questions, total, step, current, pending } = form
  const locked = disabled || Boolean(pending)
  const review = Boolean(elicitation.review)
  const number = step + 1
  const typeDigit = current ? typeSomethingDigit(current) : ''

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
        {total > 1 && current && !review
          ? t`The agent is asking you (question ${number} of ${total})`
          : t`The agent is asking you`}
      </p>
      {review ? (
        <div className="grid gap-2">
          <p className="text-body leading-snug">
            {t`All questions answered. The agent waits until you submit.`}
          </p>
          <SubmitButton
            disabled={locked}
            pending={pending}
            onClick={form.submitReview}
            label={t`Submit answers`}
          />
        </div>
      ) : current ? (
        <div className="grid gap-2">
          <p className="text-body leading-snug font-semibold">
            {current.question}
          </p>
          {current.multi_select ? (
            <p className="text-meta text-brand-label">
              {t`Multiple choice: tap to tick options; you can add your own answer too.`}
            </p>
          ) : null}
          {current.options.slice(0, KEY_DIGITS).map((opt, oi) => (
            <AskOption
              key={`${oi}-${opt.label}`}
              option={opt}
              index={oi}
              checked={form.sel.picks.includes(oi)}
              multi={Boolean(current.multi_select)}
              disabled={locked}
              onClick={() =>
                current.multi_select ? form.toggle(oi) : form.pick(oi)
              }
            />
          ))}
          <AskTypedAnswer
            // a fresh field per question
            key={`${step}:${current.question}`}
            value={form.sel.other}
            placeholder={
              current.has_preview
                ? t`Add a note to your pick…`
                : t`${typeDigit}. Type your own answer…`
            }
            disabled={
              locked || (Boolean(current.has_preview) && !form.sel.picks.length)
            }
            onChange={form.setOther}
            onEnter={() => {
              if (form.answered) form.next()
            }}
          />
          {current.multi_select || current.has_preview || form.sel.other ? (
            <SubmitButton
              disabled={locked || !form.answered}
              pending={pending}
              onClick={form.next}
              label={total > 1 ? t`Next question` : t`Submit answer`}
            />
          ) : null}
        </div>
      ) : (
        <div className="grid gap-2">
          <ul className="grid gap-1" data-testid="ask-summary">
            {questions.map((q, i) => (
              <li key={`${i}-${q.question}`}>
                <Button
                  variant="plain"
                  type="button"
                  disabled={locked}
                  onClick={() => form.goTo(i)}
                  className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-2 py-1 text-left text-caption"
                >
                  <span className="text-brand-label">
                    {q.header || q.question}
                  </span>
                  <span className="font-medium break-words">
                    {askAnswerLabel(q, form.sels[i]) || t`Not answered`}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          <SubmitButton
            disabled={locked || !form.allAnswered}
            pending={pending}
            onClick={form.submit}
            label={t`Submit answers`}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {step > 0 && !review ? (
          <Button
            variant="key"
            type="button"
            disabled={locked}
            onClick={() => form.goTo(step - 1)}
            className={cardButton}
          >
            {t`Previous`}
          </Button>
        ) : null}
        <Button
          variant="key"
          type="button"
          disabled={locked}
          onClick={form.cancel}
          className={cn(cardButton, promptButtonClass(pending, 'cancel'))}
        >
          {t`Cancel (Esc)`}
        </Button>
      </div>
      <PromptActionStatus
        pending={pending}
        idle={
          current && total > 1
            ? t`Answers are sent together when you submit.`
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

function AskOption({
  option,
  index,
  checked,
  multi,
  disabled,
  onClick,
}: {
  option: ElicitOption
  index: number
  checked: boolean
  multi: boolean
  disabled: boolean
  onClick: () => void
}) {
  const preview = option.preview?.trim()
  return (
    <Fragment>
      <Button
        variant="key"
        type="button"
        disabled={disabled}
        aria-pressed={checked}
        onClick={onClick}
        className={cn(
          'grid min-h-12 gap-0.5 px-3 py-2.5 text-left disabled:opacity-40',
          checked && 'border-brand-running bg-brand-running/10',
        )}
      >
        <span className="text-body font-medium">
          {checked && multi ? '✓ ' : ''}
          {index + 1}. {option.label}
        </span>
        {option.description ? (
          <span className="text-caption text-brand-muted">
            {option.description}
          </span>
        ) : null}
      </Button>
      {preview ? (
        // the TUI draws this on the right of the list; on a phone it sits
        // under its option (questions say "the version on the right")
        <pre
          data-testid="ask-option-preview"
          className={cn(
            '-mt-1 max-h-48 min-w-0 max-w-full overflow-auto rounded-control bg-brand-surface px-3 py-2 font-mono text-meta leading-snug text-brand-muted',
            // a box-drawn mockup only reads with its lines intact: scroll
            // sideways; a prose draft wraps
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
}

/** Claude's "Type something" row, or the note on a preview pick */
function AskTypedAnswer({
  value,
  placeholder,
  disabled,
  onChange,
  onEnter,
}: {
  value: string
  placeholder: string
  disabled: boolean
  onChange: (text: string) => void
  onEnter: () => void
}) {
  const { t } = useLingui()
  return (
    <form
      data-testid="ask-typed"
      onSubmit={(event) => {
        event.preventDefault()
        if (!disabled) onEnter()
      }}
    >
      <Input
        variant="field"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={t`Your own answer`}
        enterKeyHint="next"
        maxLength={2000}
      />
    </form>
  )
}

function SubmitButton({
  disabled,
  pending,
  onClick,
  label,
}: {
  disabled: boolean
  pending: PromptPending | null
  onClick: () => void
  label: string
}) {
  return (
    <Button
      variant="solid"
      type="button"
      disabled={disabled}
      onClick={onClick}
      data-testid="ask-submit"
      className={cn(
        'flex min-h-12 items-center justify-center px-3 text-body disabled:opacity-40',
        promptButtonClass(pending, 'submit', 'solid'),
      )}
    >
      {label}
    </Button>
  )
}

/** the agent's question card: Claude's local form, Grok / Agy's dialog */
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
  /** a key, or (Claude) a whole answer's steps */
  sendKey: AskSendFn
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
      sendKey={(key) => Promise.resolve(sendKey(key))}
      promptKey={promptKey}
      onResolve={onResolve}
    />
  )
}
