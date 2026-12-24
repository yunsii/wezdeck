// 让 agent 找 (session.search.ask, docs/session-search.md): the search sheet
// hands the question to the host, which runs one read-only agent over the
// session catalog; this polls its job until it answers. A newer question, or
// leaving agent mode, drops the older poll.
import { useEffect, useRef, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import type { AskJob, AskState } from './session-global-search-types'

const POLL_MS = 1_000
/** the host gives up at 120 s; a little more for the last poll */
const DEADLINE_MS = 135_000

export function useSessionAsk() {
  const [ask, setAsk] = useState<AskState | null>(null)
  const run = useRef(0)
  useEffect(
    () => () => {
      run.current++
    },
    [],
  )
  const start = async (q: string) => {
    const id = ++run.current
    const started = Date.now()
    const live = () => id === run.current
    setAsk({ q, started })
    trace('session-search-ask', { stage: 'start', q_chars: q.length })
    try {
      const reply = (await hostWrite('session.search.ask', { q })) as {
        job?: string
      }
      if (!reply.job) throw new Error('no job')
      while (live()) {
        const status = (await hostRead('session.search.ask.job', {
          job: reply.job,
        })) as { job: AskJob }
        if (!live()) return
        const job = status.job
        setAsk({ q, started, job })
        if (job.stage !== 'running') {
          trace('session-search-ask', {
            stage: job.stage,
            ms: Date.now() - started,
            host_ms: job.ms,
            n: job.items?.length ?? 0,
            candidates: job.candidates,
            provider: job.provider,
            error: job.error,
          })
          return
        }
        if (Date.now() - started > DEADLINE_MS)
          throw new Error('the agent did not answer in time')
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
    } catch (cause) {
      if (!live()) return
      const error = (cause as Error).message
      setAsk({ q, started, error })
      trace('session-search-ask', {
        stage: 'error',
        ms: Date.now() - started,
        error,
      })
    }
  }
  const clear = () => {
    run.current++
    setAsk(null)
  }
  return { ask, start, clear }
}
