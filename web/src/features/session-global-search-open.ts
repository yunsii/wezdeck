// Opening a search result: a running one navigates to its page, a closed one
// is resumed (or forked) by the host first (docs/session-search.md).
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'

import { useLocale } from '#/lib/locale-context'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { sessionIdFor } from '#/lib/session-ids'

import { prefetchSession } from './console-sessions'
import type { SearchDetail } from './session-global-search-types'

export function useOpenResult(onOpened: () => void) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const navigate = useNavigate()
  const client = useQueryClient()
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const go = async (item: SearchDetail, fork = false) => {
    if (opening) return
    // one result per WezDeck session: land on its page, not on the chat
    let target = item.session || sessionIdFor(item.id)
    const isTarget = (id?: string) =>
      Boolean(id) && sessionIdFor(id) === sessionIdFor(target)
    setOpening(true)
    setError('')
    try {
      if (!item.open || fork) {
        const reply = (await hostWrite('session.open', {
          key: item.key,
          ...(fork ? { fork } : {}),
        })) as {
          session_id?: string
          job?: string
        }
        if (
          fork ||
          (!isTarget(reply.session_id) && reply.session_id !== item.id)
        ) {
          if (!reply.job)
            throw new Error(t`The requested conversation did not start`)
          const deadline = Date.now() + (fork ? 90_000 : 35_000)
          for (;;) {
            const status = (await hostRead('session.open.job', {
              job: reply.job,
            })) as {
              job: { stage: string; session_id?: string; error?: string }
            }
            if (fork && status.job.stage === 'done' && status.job.session_id) {
              target = status.job.session_id
              break
            }
            if (
              status.job.stage === 'done' &&
              (isTarget(status.job.session_id) ||
                status.job.session_id === item.id)
            )
              break
            if (status.job.stage === 'failed')
              throw new Error(
                status.job.error || t`The requested conversation did not start`,
              )
            if (Date.now() >= deadline)
              throw new Error(t`Conversation startup is still in progress`)
            await new Promise((resolve) => setTimeout(resolve, 500))
          }
        }
      }
      await Promise.race([
        prefetchSession(client, target),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ])
      void client.invalidateQueries({ queryKey: ['remote', 'sessions'] })
      await navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: locale === 'en' ? undefined : locale, id: target },
      })
      onOpened()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setOpening(false)
    }
  }

  return { go, opening, error, clearError: () => setError('') }
}
