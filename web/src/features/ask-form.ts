// The agent's question card as a local form (Claude, Grok, Agy): taps and
// typed text change only this state; Submit compiles the whole answer
// (buildAskSteps, per agent) and sends it in one write. Nothing reaches the pane per tap, so the card
// never has to guess which question the TUI is on.
import { useState } from 'react'

import { createSerialQueue } from '#/lib/optimistic-state'
import { usePromptAction } from './prompt-action-state'
import {
  askAgent,
  askAnswered,
  askTypeKey,
  buildAskSteps,
  emptySelection,
} from './ask-keys'
import type { AskSelection, AskStep } from './ask-keys'
import type { Elicitation, PromptResolveFn } from './session-elicitation'

/** a key (Escape) or a whole answer into the agent pane */
export type AskSendFn = (
  key: string | Array<AskStep>,
) => Promise<unknown> | void

const askQueue = createSerialQueue()

type Form = { id: string; step: number; sels: Array<AskSelection> }

export function useAskForm({
  agent: agentName,
  elicitation,
  send,
  hostPromptKey,
  onResolve,
}: {
  agent?: string
  elicitation: Elicitation
  send: AskSendFn
  hostPromptKey?: string
  onResolve?: PromptResolveFn
}) {
  const questions = elicitation.questions
  const total = questions.length
  const askId = elicitation.tool_call_id ?? ''
  const promptKey = hostPromptKey ?? askId
  const agent = askAgent(agentName)
  const queueKey = `ask:${promptKey}`
  const fresh = (): Form => ({
    id: askId,
    step: 0,
    sels: questions.map(() => emptySelection()),
  })
  const [stored, setForm] = useState<Form>(fresh)
  const form = stored.id === askId ? stored : fresh()
  // step === total: the summary page (several questions only)
  const step = Math.min(form.step, total > 1 ? total : total - 1)
  const current = step < total ? questions[step] : undefined
  const sel = form.sels[step] ?? emptySelection()
  /** the own-words row's key on this question ('' = none: Agy's earlier multi lists) */
  const typeKey = current ? askTypeKey(agent, current, step, total) : ''
  const { pending, run } = usePromptAction(
    `${askId}:${elicitation.review ? 'review' : 'ask'}`,
  )
  const allAnswered = questions.every((q, i) => askAnswered(q, form.sels[i]))

  const update = (next: Partial<Form>) => setForm({ ...form, ...next })
  const setSel = (patch: Partial<AskSelection>) =>
    update({
      sels: form.sels.map((s, i) => (i === step ? { ...s, ...patch } : s)),
    })
  const goTo = (to: number) => update({ step: to })

  const submitSteps = async (steps: Array<AskStep>) => {
    const execute = async () =>
      (
        await askQueue.enqueue(
          queueKey,
          async () => (await send(steps)) !== false,
        )
      ).ok
    if (onResolve) {
      await onResolve({ kind: 'prompt-submit', promptKey, execute })
      return
    }
    await run('submit', execute)
  }

  const submit = (sels = form.sels) =>
    submitSteps(buildAskSteps(agent, questions, sels))
  const submitReview = () =>
    submitSteps(buildAskSteps(agent, questions, form.sels, true))

  /** single-select tap: pick it and move on; a lone plain question submits */
  const pick = (index: number) => {
    if (!current) return
    const nextSel: AskSelection = {
      picks: [index],
      other: current.has_preview ? sel.other : '',
    }
    const sels = form.sels.map((s, i) => (i === step ? nextSel : s))
    if (current.has_preview) {
      setForm({ ...form, sels }) // a note may follow; Next moves on
      return
    }
    if (total === 1) {
      setForm({ ...form, sels })
      void submit(sels)
      return
    }
    setForm({ ...form, sels, step: step + 1 })
  }

  const toggle = (index: number) =>
    setSel({
      picks: sel.picks.includes(index)
        ? sel.picks.filter((i) => i !== index)
        : [...sel.picks, index].sort((a, b) => a - b),
    })

  /** typed text: a single-select answer replaces the pick */
  const setOther = (other: string) =>
    setSel(
      current && !current.multi_select && !current.has_preview
        ? { other, picks: [] }
        : { other },
    )

  /** Next on a question: the summary after the last; one question submits */
  const next = () => {
    if (total === 1) void submit()
    else goTo(step + 1)
  }

  const cancel = () => {
    askQueue.abort(queueKey)
    setForm(fresh())
    if (onResolve) {
      void onResolve({
        kind: 'prompt-cancel',
        promptKey,
        execute: async () => (await send('Escape')) !== false,
      })
      return
    }
    void run('cancel', () => send('Escape'), { kind: 'cancel' })
  }

  return {
    questions,
    total,
    step,
    current,
    sel,
    typeKey,
    sels: form.sels,
    allAnswered,
    answered: current ? askAnswered(current, sel) : allAnswered,
    pending,
    pick,
    toggle,
    setOther,
    next,
    goTo,
    submit: () => void submit(),
    submitReview: () => void submitReview(),
    cancel,
  }
}
